# Code signing

Signing proves the installer came from you and was not changed. Without it, Windows shows an "unknown publisher" warning to people who download Skyfall.

The release workflow signs the installer, `Skyfall.exe` and the three native helpers as soon as the settings below exist. If signing is on and any file cannot be signed, the release stops. If signing is off, the release still works and shows a warning.

## Option A: cloud signing (recommended)

Uses [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart), which was called Trusted Signing. Check that you can use it first: Microsoft offers publicly trusted certificates to **individual developers in the United States and Canada**, and to organizations in more countries (the link has the list).

1. Create an Artifact Signing account, pass the identity check, and create a **Public Trust** certificate profile.
2. Create an app registration with a client secret, and give it the **Artifact Signing Certificate Profile Signer** role.
3. In GitHub, open **Settings → Secrets and variables → Actions** and add:

| Name | Kind | Value |
|---|---|---|
| `AZURE_TENANT_ID` | Secret | Directory (tenant) ID |
| `AZURE_CLIENT_ID` | Secret | Application (client) ID |
| `AZURE_CLIENT_SECRET` | Secret | The client secret's value |
| `SKYFALL_SIGN_ENDPOINT` | Variable | Your account's region address, such as `https://eus.codesigning.azure.net` |
| `SKYFALL_SIGN_ACCOUNT` | Variable | Artifact Signing account name |
| `SKYFALL_SIGN_PROFILE` | Variable | Certificate profile name |
| `SKYFALL_SIGN_PUBLISHER` | Variable | The name on the certificate, exactly as shown |

## Option B: a certificate file

If you already have a `.pfx` code-signing certificate, add two secrets: `CSC_LINK` (the file as base64 text) and `CSC_KEY_PASSWORD`.

## Keep signing once you start

A signed copy of Skyfall only accepts updates signed with the same publisher name. If a later release is unsigned, or the name changes, those copies refuse the update and people have to install it by hand.

## How it is tested

Every push builds the installer with a throwaway certificate, checks every signature with `scripts/verify-signatures.ps1`, then installs Skyfall and updates it to a newer version (`desktop/scripts/test-update.js`).
