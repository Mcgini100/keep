# Giving Keep its own signing key

Android only installs an update if it is signed by the same key as the app it replaces. Until now every Keep release has been signed with the key in Expo's project template. That key is public, so anyone can sign an APK that Android accepts as an update to Keep.

The build is ready to switch to a private key. You need to create the key and give it to GitHub once.

## What happens to people who already have Keep

| Phone | Result |
| --- | --- |
| Android 9 or newer | Updates as usual and keeps the library. From then on, the phone accepts only the private key. |
| Android 7 or 8 | Updates as usual, but the phone keeps checking the old public key. These versions don't support changing keys; only uninstalling could change that. |

This works because the APK carries a statement, signed by the old key, that the new key replaces it.

Someone who never installs the switched release stays on the old key, so switch soon and ask people to update.

## Steps

**1. Create the key.** You need `keytool`, which comes with Java. In PowerShell:

```powershell
keytool -genkeypair -keystore keep.jks -alias keep -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Keep"
```

It asks you to choose a password.

**2. Back it up now.** Store `keep.jks` and its password in two safe places, such as a password manager and an offline drive. If you lose them, nobody on Android 9 or newer can ever update Keep again without uninstalling. Never commit the file or paste it into a chat.

**3. Copy it as text.**

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\keep.jks")) | Set-Clipboard
```

**4. Add the secrets.** On GitHub, open **Settings → Secrets and variables → Actions** and add:

| Secret | Value |
| --- | --- |
| `KEEP_KEYSTORE_BASE64` | the copied text |
| `KEEP_KEYSTORE_PASSWORD` | the password |
| `KEEP_KEY_ALIAS` | `keep` |

On the **Variables** tab, add `KEEP_REQUIRE_PRIVATE_KEY` with the value `true`. If the secrets ever go missing, the release then fails instead of publishing an APK that phones reject.

**5. Test before releasing.** Open a pull request, download its `keep-apk` artifact and install it over your current Keep. Check that your library is still there. Then merge.

After that, don't go back: a build signed only with the old key won't install over the new one.
