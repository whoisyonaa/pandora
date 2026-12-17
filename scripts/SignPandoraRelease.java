import com.android.apksig.ApkSigner;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Properties;

/** Local-only release signer. Credentials only enter this short-lived JVM from the owner's files. */
class SignPandoraRelease {
    private static Path regular(Path path) throws Exception {
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                || !path.equals(path.toRealPath())) throw new IllegalArgumentException();
        return path;
    }

    private static char[] password(Properties p, String name) {
        String s = p.getProperty(name);
        if (s == null || s.isEmpty()) throw new IllegalArgumentException();
        return s.toCharArray();
    }

    public static void main(String[] args) {
        String step = "configuration";
        Properties p = new Properties();
        char[] storePassword = null, keyPassword = null;
        Path scratch = null;
        int status = 0;
        try {
            if (args.length != 6 || !args[3].matches("[0-9a-f]{64}") || !args[4].matches("[0-9a-f]{64}")
                    || !args[5].matches("\\d+\\.\\d+\\.\\d+"))
                throw new IllegalArgumentException();
            Path root = Path.of("").toAbsolutePath().normalize();
            if (!root.toRealPath().equals(root)) throw new IllegalArgumentException();
            Path signing = Path.of(args[0]).toAbsolutePath().normalize();
            Path unsigned = regular(Path.of(args[1]).toAbsolutePath().normalize());
            Path out = Path.of(args[2]).toAbsolutePath().normalize();
            Path releases = root.resolve("release/update").resolve(args[5]);
            if (!unsigned.equals(root.resolve("android/app/build/outputs/apk/release/app-release-unsigned.apk"))
                    || !out.getParent().equals(releases) || !out.getFileName().toString().equals("Pandora-Android-" + args[5] + ".apk")
                    || !releases.toRealPath().equals(releases) || Files.exists(out, LinkOption.NOFOLLOW_LINKS)
                    || !signing.toRealPath().equals(signing)) throw new IllegalArgumentException();
            step = "prepared APK fingerprint";
            byte[] apkHash = MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(unsigned));
            if (!MessageDigest.isEqual(HexFormat.of().parseHex(args[4]), apkHash)) throw new IllegalArgumentException();
            step = "configuration";
            Path config = regular(signing.resolve("keystore.properties"));
            Path keyfile = regular(signing.resolve("pandora-release.jks"));
            step = "keystore";
            try (InputStream input = Files.newInputStream(config)) { p.load(input); }
            storePassword = password(p, "storePassword");
            keyPassword = password(p, "keyPassword");
            String alias = p.getProperty("keyAlias");
            p.clear();
            if (alias == null || alias.isEmpty()) throw new IllegalArgumentException();
            KeyStore ks = KeyStore.getInstance(keyfile.toFile(), storePassword);
            if (!ks.isKeyEntry(alias)) throw new IllegalArgumentException();
            Certificate[] chain = ks.getCertificateChain(alias);
            if (chain == null || chain.length == 0) throw new IllegalArgumentException();
            List<X509Certificate> certificates = new ArrayList<>();
            for (Certificate certificate : chain) certificates.add((X509Certificate) certificate);
            String fingerprint = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(certificates.getFirst().getEncoded()));
            step = "historical certificate mismatch";
            if (!MessageDigest.isEqual(HexFormat.of().parseHex(args[3]), HexFormat.of().parseHex(fingerprint)))
                throw new IllegalArgumentException();
            step = "private signing handle";
            var key = ks.getKey(alias, keyPassword);
            if (!(key instanceof PrivateKey privateKey)) throw new IllegalArgumentException();
            step = "APK signing";
            scratch = Files.createTempFile(releases, ".pandora-sign-", ".apk");
            var signer = new ApkSigner.SignerConfig.Builder("PANDORA", privateKey, certificates).build();
            new ApkSigner.Builder(List.of(signer))
                .setInputApk(unsigned.toFile()).setOutputApk(scratch.toFile())
                .setV1SigningEnabled(true).setV2SigningEnabled(true).setV3SigningEnabled(true)
                .setV4SigningEnabled(false).setOtherSignersSignaturesPreserved(false)
                .setDebuggableApkPermitted(false).build().sign();
            Files.move(scratch, out);
            scratch = null;
            System.out.println("Signed APK with the verified historical certificate SHA-256 " + fingerprint);
        } catch (Exception error) {
            // Exceptions may contain local metadata. Never print messages or stack traces here.
            System.err.println("Pandora signing stopped at: " + step);
            if (scratch != null) {
                try { Files.deleteIfExists(scratch); } catch (Exception ignored) { }
            }
            status = 1;
        } finally {
            p.clear();
            if (storePassword != null) Arrays.fill(storePassword, '\0');
            if (keyPassword != null) Arrays.fill(keyPassword, '\0');
        }
        if (status != 0) System.exit(status);
    }
}
