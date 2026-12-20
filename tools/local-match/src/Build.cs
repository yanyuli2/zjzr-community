using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using System.Security.Cryptography.X509Certificates;
using System.Text;

// Packed resources are from the patch project only. The caller must supply the exact original.
static class LocalBuild {
    const string BaseHash = "30a718d6b93ba3502db59c23765d5e11a524efda20ae36ad5e20b231fd212ef8";
    const string Profile = "assets/3128961a696412621be73487e1232f19";
    const string Scene   = "assets/260b0f35a73da955b4e339692eb0604f";
    const string Entry   = "assets/d49847e396c6be0e13cbfae2c44d0306";
    const string Portrait= "assets/1a8764cbe4468996bb87d91d90fadf9c";
    const string MF="META-INF/MANIFEST.MF", SF="META-INF/LOCAL.SF", RSAFile="META-INF/LOCAL.RSA";
    static readonly Encoding ascii=Encoding.ASCII;

    public static string Home {
        get {
            string local=Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local) || local.StartsWith(@"\\") || Path.GetPathRoot(local).Length!=3 ||
                new DriveInfo(Path.GetPathRoot(local)).DriveType==DriveType.Network)
                throw new InvalidDataException("未找到当前用户的本地应用目录。");
            return Path.Combine(local,"LocalMatchKit","fix131");
        }
    }
    static X509Certificate2 LoadIdentity() {
        string dir=Path.Combine(Home,"identity");
        string key=Path.Combine(dir,"local.bin");
        Directory.CreateDirectory(dir);
        if (!File.Exists(key)) {
            using (var rsa=new RSACng(2048)) {
                var req=new CertificateRequest("CN=Local Match Test",rsa,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
                using (var cert=req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1),DateTimeOffset.UtcNow.AddYears(30))) {
                    var raw=cert.Export(X509ContentType.Pfx);
                    try {
                        var encoded=ProtectedData.Protect(raw,null,DataProtectionScope.CurrentUser);
                        string stage=Path.Combine(dir,Guid.NewGuid().ToString("N")+".tmp");
                        bool own=false;
                        try {
                            using (var f=new FileStream(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                                own=true; f.Write(encoded,0,encoded.Length);
                                f.Flush(true);
                            }
                            using(var test=OpenIdentity(stage)) {
                                if(!test.HasPrivateKey || !cert.Equals(test))throw new CryptographicException();
                            }
                            try {File.Move(stage,key);own=false;}
                            catch(IOException) { if(!File.Exists(key))throw; }
                        } finally {if(own)File.Delete(stage);}
                    } finally { Array.Clear(raw,0,raw.Length); }
                }
            }
        }
        try {return OpenIdentity(key);}
        catch(CryptographicException) {
            throw new InvalidDataException("此用户的签名密钥无法读取，请使用原 Windows 账户或恢复原密钥。未更换签名。");
        }
    }
    static X509Certificate2 OpenIdentity(string key) {
        var pfx=ProtectedData.Unprotect(File.ReadAllBytes(key),null,DataProtectionScope.CurrentUser);
        try {return new X509Certificate2(pfx,(string)null,X509KeyStorageFlags.EphemeralKeySet);}
        finally {Array.Clear(pfx,0,pfx.Length);}
    }
    static byte[] PackSignature(byte[] sf, X509Certificate2 cert) {
        var signed=new SignedCms(new ContentInfo(sf),true);
        var signer=new CmsSigner(SubjectIdentifierType.IssuerAndSerialNumber,cert);
        signer.DigestAlgorithm=new Oid("2.16.840.1.101.3.4.2.1");
        signer.IncludeOption=X509IncludeOption.EndCertOnly;
        signed.ComputeSignature(signer,true);
        return signed.Encode();
    }
    static byte[] Read(Stream input) {
        using(input) using(var buf=new MemoryStream()) {input.CopyTo(buf);return buf.ToArray();}
    }
    static byte[] Resource(string name) {
        return Read(Assembly.GetExecutingAssembly().GetManifestResourceStream(name));
    }
    static string Sum(byte[] b) {
        using(var alg=SHA256.Create()) return Convert.ToBase64String(alg.ComputeHash(b));
    }
    static string Hex(byte[] b) {return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();}
    static string Section(string name,string digest) {
        string line="Name: "+name;
        if(line.Length>70)line=line.Insert(70,"\r\n ");
        return line+"\r\nSHA-256-Digest: "+digest+"\r\n\r\n";
    }
    static void AddData(Dictionary<string,string> hashes,string name,byte[] data,StringBuilder mf,StringBuilder sf) {
        var hash=Sum(data);
        hashes.Add(name,hash);
        string section=Section(name,hash);
        mf.Append(section);
        sf.Append(Section(name,Sum(ascii.GetBytes(section))));
    }
    static void Verify(Stream s,Dictionary<string,string> hashes, byte[] expectedManifest,byte[] expectedFile,X509Certificate2 cert) {
        s.Position=0;
        using (var result=new ZipArchive(s,ZipArchiveMode.Read,true)) {
            var m=Read(result.GetEntry(MF).Open());var f=Read(result.GetEntry(SF).Open());
            if(Sum(m)!=Sum(expectedManifest) || Sum(f)!=Sum(expectedFile))throw new InvalidDataException("清单校验失败。");
            var signed=new SignedCms(new ContentInfo(f),true);
            signed.Decode(Read(result.GetEntry(RSAFile).Open()));
            signed.CheckSignature(true);
            if(signed.SignerInfos.Count!=1 || !cert.Equals(signed.SignerInfos[0].Certificate))
                throw new InvalidDataException("本机签名校验失败。");
            if(result.Entries.Count!=7757 || hashes.Count!=7754)throw new InvalidDataException("条目数不符。");
            foreach(var item in result.Entries) {
                if(item.FullName==MF || item.FullName==SF || item.FullName==RSAFile)continue;
                if(!hashes.ContainsKey(item.FullName) || hashes[item.FullName]!=Sum(Read(item.Open())))
                    throw new InvalidDataException("输出内容校验失败。");
                hashes.Remove(item.FullName);
            }
            if(hashes.Count!=0)throw new InvalidDataException("清单不完整。");
        }
    }
    public static string Run(string file,Action<int,string> show) {
        if(!String.Equals(Path.GetExtension(file),".apk",StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("请选择一个原版 .apk 文件。");
        string full=Path.GetFullPath(file);
        if(full.StartsWith(@"\\") || new DriveInfo(Path.GetPathRoot(full)).DriveType==DriveType.Network)
            throw new InvalidDataException("请将原包放在本机磁盘中。");
        show(3,"核对原包版本");
        using(var src=new FileStream(full,FileMode.Open,FileAccess.Read,FileShare.Read)) {
            using(var alg=SHA256.Create()) if (src.Length>256L*1024*1024 || Hex(alg.ComputeHash(src))!=BaseHash)
                throw new InvalidDataException("原包不匹配。仅接受说明中 SHA-256 为 30a718d6…12ef8 的版本。4.4、修复版和损坏的文件均不适用。");
            src.Position=0;
            string dir=Path.Combine(Home,"output");
            Directory.CreateDirectory(dir);
            string final=Path.Combine(dir,"fix131-local-"+DateTime.UtcNow.ToString("yyyyMMdd-HHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,8)+".apk");
            string work=final+".partial";
            var overlay=new Dictionary<string,byte[]> {
                {Entry,Resource("entry")},{Scene,Resource("scene")},{Profile,Resource("profile")}
            };
            var mf=new StringBuilder("Manifest-Version: 1.0\r\n\r\n");
            var sf=new StringBuilder();
            var hashes=new Dictionary<string,string>();
            show(10,"准备本机专用签名");
            if (new DriveInfo(Path.GetPathRoot(dir)).AvailableFreeSpace<220L*1024*1024)
                throw new IOException("输出盘空间不足，请先留出 220 MB。");
            using(var cert=LoadIdentity())
            using(var zip=new ZipArchive(src,ZipArchiveMode.Read,true)) {
                if(!cert.HasPrivateKey)throw new InvalidOperationException("本机签名不可用。");
                bool own=false;
                try {
                    using(var dst=new FileStream(work,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None,131072)) {
                        own=true;
                        var z=new AlignedZip(dst);
                        int i=0;
                        var items=new List<string>();
                        show(15,"写入本地存档入口和游戏补丁");
                        foreach(var it in zip.Entries) {
                            string n=it.FullName;
                            if(n==MF || n=="META-INF/APPSTORE.RSA" || n=="META-INF/APPSTORE.SF")continue;
                            byte[] data;
                            if(!overlay.TryGetValue(n,out data))data=Read(it.Open());
                            items.Add(n);
                            AddData(hashes,n,data,mf,sf);
                            if(++i%512==0)show(15+25*i/7754,"从原包读取资源   "+i+" / 7754");
                        }
                        foreach(var module in overlay.Keys) if(!hashes.ContainsKey(module)) throw new InvalidDataException("缺少目标模块。");
                        overlay.Add(Portrait,Resource("portraits"));items.Add(Portrait);
                        AddData(hashes,Portrait,overlay[Portrait],mf,sf);
                        show(41,"使用当前用户的本机密钥签名");
                        byte[] man=ascii.GetBytes(mf.ToString());
                        string h=Sum(man);
                        byte[] signature=ascii.GetBytes("Signature-Version: 1.0\r\nSHA-256-Digest-Manifest: "+h+"\r\n\r\n"+sf);
                        z.Write(MF,man); z.Write(SF,signature); z.Write(RSAFile,PackSignature(signature,cert));
                        i=0;
                        foreach(string name in items){
                            byte[] data;
                            if(!overlay.TryGetValue(name,out data))data=Read(zip.GetEntry(name).Open());
                            z.Write(name,data);
                            if(++i%512==0)show(42+40*i/7754,"写入安装包   "+i+" / 7754");
                        }
                        z.Finish();
                        dst.Flush(true);
                        show(84,"复核签名和全部文件");
                        Verify(dst,hashes,man,signature,cert);
                    }
                    File.Move(work,final);
                    own=false;
                } finally {if(own)File.Delete(work);}
            }
            show(100,"已生成本机测试包");
            return final;
        }
    }
}
// Standard ZIP32, stored entries. This release fits well below 4 GiB.
// Align native libraries to 16 KiB and other payloads to four bytes.
sealed class AlignedZip {
    readonly BinaryWriter zip;
    readonly MemoryStream central=new MemoryStream();
    readonly BinaryWriter index;
    int count;
    static readonly uint[] table=MakeTable();
    static uint[] MakeTable() {
        uint[] t=new uint[256];
        for(uint x=0;x<256;x++){
            uint r=x;
            for(int k=0;k<8;k++)r=(r>>1)^((r&1)!=0?0xedb88320u:0);
            t[x]=r;
        }return t;
    }
    static void Fields(BinaryWriter b,uint crc,int size,int name,int extra) {
        b.Write((ushort)20);b.Write((ushort)0);b.Write((ushort)0);
        b.Write((ushort)0);b.Write((ushort)0x5821); // 2024-01-01
        b.Write(crc);b.Write(size);b.Write(size);b.Write((ushort)name);b.Write((ushort)extra);
    }
    public AlignedZip(Stream dest) {zip=new BinaryWriter(dest);index=new BinaryWriter(central);}
    public void Write(string name,byte[] data) {
        byte[] bytes=Encoding.ASCII.GetBytes(name);
        int offset=checked((int)zip.BaseStream.Position);
        int align=name.EndsWith(".so",StringComparison.Ordinal)?16384:4;
        int extra=(align-(offset+30+bytes.Length)%align)%align;
        if(extra>0 && extra<4)extra+=align;
        uint crc=0xffffffffu;
        foreach(byte val in data)crc=(crc>>8)^table[(crc^val)&255];
        crc=~crc;
        zip.Write(0x04034b50);Fields(zip,crc,data.Length,bytes.Length,extra);
        zip.Write(bytes);
        if(extra>0){zip.Write((ushort)0x7a71);zip.Write((ushort)(extra-4));zip.Write(new byte[extra-4]);}
        zip.Write(data);
        index.Write(0x02014b50);index.Write((ushort)20);Fields(index,crc,data.Length,bytes.Length,0);
        index.Write((ushort)0);index.Write((ushort)0);index.Write((ushort)0);
        index.Write(0);index.Write(offset);index.Write(bytes);
        count++;
    }
    public void Finish(){
        int pos=checked((int)zip.BaseStream.Position);
        index.Flush();zip.Write(central.ToArray());
        zip.Write(0x06054b50);zip.Write(0);zip.Write((ushort)count);zip.Write((ushort)count);
        zip.Write((int)central.Length);zip.Write(pos);zip.Write((ushort)0);zip.Flush();
    }
}
