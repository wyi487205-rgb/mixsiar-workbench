# Windows x64 runtime installer source audit

Verified 2026-11-17. Read-only research: no installers executed, no existing R/JAGS environment changed. JAGS installer bytes were downloaded into memory only for hashing. This document is the only file written by this research task.

## Recommended fixed downloads

Use R **4.5.3 x64** and JAGS **4.3.2**, while preferring an already working supported R installation. Never uninstall or overwrite the existing IsotopePractice R 4.6.2. Do not require winget; its Microsoft-hosted manifests are checksum evidence only, and its `uninstallPrevious` upgrade behavior must not be copied.

| Item | Fixed official download | SHA256 | Evidence |
| --- | --- | --- | --- |
| R 4.5.3 x64 | https://cloud.r-project.org/bin/windows/base/old/4.5.3/R-4.5.3-win.exe | `768AE31BB0B6056DEF5B1A9789A7DC49306BD037D69B0A99CDD90183AA0C1A31` | [Microsoft manifest](https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/r/RProject/R/4.5.3/RProject.R.installer.yaml), package version 4.5.3, release date 2026-03-12 |
| R 4.4.3 x64, historical alternative | https://cloud.r-project.org/bin/windows/base/old/4.4.3/R-4.4.3-win.exe | `7EDDFBAB527AA3DC784EF165D9393EA85D3B93810E37FCF24B9C20087E2BBD29` | [Microsoft manifest](https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/r/RProject/R/4.4.3/RProject.R.installer.yaml) |
| JAGS 4.3.2 | https://downloads.sourceforge.net/project/mcmc-jags/JAGS/4.x/Windows/JAGS-4.3.2.exe | `197F3B32F35462FDBBB566035F459BADE6C61207FB2BADA265BE1504C0FA414F` | Actual official download audit below |

The [JAGS official Windows directory README](https://sourceforge.net/projects/mcmc-jags/files/JAGS/4.x/Windows/) states that the signed 4.3.2 Windows release was built with Rtools45 and is suitable for R 4.5.x; earlier releases used earlier toolchains. This favors R 4.5.3 over 4.4.3 for a fresh install. Do not confuse the 2023 source-release date with the Windows binary uploaded on 2025-12-15. [CRAN rjags](https://cran.r-project.org/web/packages/rjags/index.html) currently provides version 4-18 Windows binaries for R 4.5 (oldrel) and 4.6 (release), requires JAGS 4.x.y, and needs compilation when installed from source. Binary availability is time-dependent; resolve and verify the dependency closure at installation time.

### JAGS executable checksum provenance

The [official file page](https://sourceforge.net/projects/mcmc-jags/files/JAGS/4.x/Windows/JAGS-4.3.2.exe/download) is reachable from the official Windows directory. Its directory HTML `net.sf.files` metadata records SHA1 `0a33d4eeb76123993ba0813f0f4137afd915c9a6`, MD5 `1ca06a15d4b03b1248129ed84037207f`, and **sha256: null**. A matching winget 4.3.2 manifest was not found; do not claim Microsoft published this JAGS SHA256.

This audit followed the official downloads URL's HTTPS 302 redirect to the `cytranet-dal.dl.sourceforge.net` mirror, read the actual executable using .NET HttpClient, and computed hashes with `System.Security.Cryptography`:

```text
HTTP 200; Content-Type application/octet-stream
Length: 29014264 bytes
First four bytes: 4D5A9000 (MZ executable)
SHA1:   0A33D4EEB76123993BA0813F0F4137AFD915C9A6
SHA256: 197F3B32F35462FDBBB566035F459BADE6C61207FB2BADA265BE1504C0FA414F
```

The independently computed SHA1 matches the publisher-hosted metadata exactly. Pin the computed SHA256 above for future downloads; treat a mismatch as an error rather than silently accepting a replacement. SHA1 was only a legacy cross-check of provenance, not the recommended download-integrity algorithm. No Authenticode verification was performed because no executable was saved/executed. The official README says it is signed; release validation should additionally inspect the downloaded signature.

## R installation and isolation

The [version-specific R 4.5.3 Windows FAQ](https://cran.r-project.org/bin/windows/base/old/4.5.3/rw-FAQ.R-4.5.3.html), sections 2.2 and 2.4, explicitly documents Windows 10 or later, x64 builds, UCRT (included in Windows 10+), `/CURRENTUSER`, `/VERYSILENT`, and `/DIR="..."`. `/CURRENTUSER` requests a per-user install even for an administrator account. Exit code 0 indicates success. The supported target Windows 11 x64 satisfies these requirements.

Candidate command, to validate in a clean Windows account before release:

```text
R-4.5.3-win.exe /CURRENTUSER /VERYSILENT /SP- /NORESTART /NOICONS /MERGETASKS="!desktopicon,!quicklaunchicon,!recordversion,!associate" /DIR="<app-user-data>\runtime\R-4.5.3"
```

Use a new app-owned version directory; refuse an unexpected nonempty target. Invoke its explicit `bin\Rscript.exe` or `bin\x64\Rscript.exe`, without editing the user's PATH, default R, or existing R libraries. The official tagged [R4.5.3 header1.iss](https://svn.r-project.org/R/tags/R-4-5-3/src/gnuwin32/installer/header1.iss) defines the four exact task IDs above, `PrivilegesRequired=none`, and `PrivilegesRequiredOverridesAllowed=commandline`. [reg64.iss](https://svn.r-project.org/R/tags/R-4-5-3/src/gnuwin32/installer/reg64.iss) gates default R registry writes behind `recordversion` and file associations behind `associate`. [Inno command-line documentation](https://jrsoftware.org/inno-setup/documentation/topic_setupcmdline.htm) confirms `!` deselects tasks, `/NOICONS` disables Start menu creation, `/SP-` disables the startup prompt, and `/NORESTART` prevents an unattended restart. These switches preserve optional default-R registrations; an ordinary uninstall entry for the new installation can still be created. Clean-system validation remains necessary. FAQ sections 2.8 and 4.14 caution against copying libraries between R minor versions and describe binary-package availability constraints. Keep app libraries isolated per `x.y` and architecture.

## JAGS installation, privilege behavior, and discovery

The [official NSIS installer source](https://sourceforge.net/p/mcmc-jags/code-0/ci/default/tree/win/jags.nsi) defines `MULTIUSER_EXECUTIONLEVEL Highest`, `MULTIUSER_INSTALLMODE_COMMANDLINE`, `MULTIUSER_USE_PROGRAMFILES64`, and install-directory suffix `JAGS\JAGS-${VERSION}`. It writes `InstallDir` under `Software\JAGS\JAGS-${VERSION}` using `SetRegView 64` and `SHELL_CONTEXT`. Its x64 payload contains `x64\bin`, `x64\modules`, and headers. The browsed source is the official default branch, with the installer file's last visible change from 2022; the exact build inputs of the December 2025 signed binary were not independently reconstructed.

The [official NSIS MultiUser documentation](https://nsis.sourceforge.io/Docs/MultiUser/Readme.html) explains that `Highest` permits mixed per-user/per-machine installation and can prompt for elevation. The enabled command-line setting supports `/CurrentUser` and `/AllUsers`. Thus JAGS is **not categorically administrator-only**, but `/S` cannot suppress Windows UAC, and an administrator account may still see a consent prompt. Do not force `RunAs` for the current-user flow.

Candidate command:

```text
JAGS-4.3.2.exe /S /CurrentUser
```

Read the actual install path after completion; expected current-user location from MultiUser defaults is `%LOCALAPPDATA%\JAGS\JAGS-4.3.2`, and all-user location is `%ProgramFiles%\JAGS\JAGS-4.3.2`. Probe both HKCU and HKLM, 64-bit and legacy 32-bit registry views, for `Software\JAGS\JAGS-4.3.2\InstallDir` (and other compatible 4.x versions). Validate files rather than trusting registry entries. Never overwrite an existing installation merely to normalize its location.

[NSIS command-line documentation](https://nsis.sourceforge.io/Docs/Chapter3.html#installerusage) defines `/S` and `/D=<absolute path>`; `/D` must be last and unquoted even with spaces. However MultiUser initialization assigns the installation directory and may override the initial `/D` value. A custom `/D` path for this JAGS binary was **not tested**, so prefer the default per-user path followed by registry discovery instead of promising app-owned custom-path support.

## rjags runtime detection and compatibility gate

[Official CRAN INSTALL](https://cran.r-project.org/web/packages/rjags/INSTALL) distinguishes `JAGS_ROOT` (a make variable for compiling from source) from `JAGS_HOME` (runtime discovery override). The [CRAN source package Windows loader](https://raw.githubusercontent.com/cran/rjags/master/R/windows/zzz.R) checks `JAGS_HOME` first; an invalid nonempty value causes an error rather than registry fallback. It expects the **version root**, e.g. `C:/Program Files/JAGS/JAGS-4.3.2`, because it appends `.Platform$r_arch` and `bin/libjags-4.dll`. Without the override it queries HKLM/HKCU `SOFTWARE\JAGS`, matches major 4, verifies DLL presence, and uses `InstallDir`. It adds the selected bin directory to the R process PATH and loads `basemod` and `bugs` from `x64/modules`.

Suggested app checks (implementation recommendations, not claims of completed acceptance testing):

1. Run the selected absolute Rscript with `--vanilla`; inspect `R.version`, `R.version$arch`, `.Machine$sizeof.pointer`, and `.libPaths()`. Require x64/8-byte pointers. An already working R4.5/4.6 can be retained; do not automatically downgrade the IsotopePractice R4.6.2.
2. Discover compatible JAGS4 installations; verify `<root>/x64/bin/libjags-4.dll` and modules. Use process-scoped `JAGS_HOME=<root>` before loading rjags, leaving user/global environment unchanged.
3. Use the selected R minor version's binary repository. Compute recursive Depends/Imports/LinkingTo closure, detect missing binaries early, and avoid an automatic source compilation fallback requiring Rtools.
4. Check exact `packageVersion("MixSIAR") == "3.1.12"`, load `rjags`, check `rjags::jags.version()`, load `MixSIAR`, and perform a tiny model compile plus actual sampling. Merely finding the DLL or parsing the path cannot establish ABI/toolchain compatibility.
5. Report incompatibility as a separate runtime repair condition; preserve existing installations. Test new installs on a clean Windows 11 x64 standard-user account and an administrator account, including UAC cancellation, retries, Unicode paths, network failure, hash failure, and interruption. This research did not run a clean VM install and does not establish clean-system acceptance.

## MixSIAR version and licensing/source references

[MixSIAR 3.1.12 DESCRIPTION](https://raw.githubusercontent.com/cran/MixSIAR/master/DESCRIPTION) specifies R>=3.6.0, JAGS>=4.3, GPL-3, and no native compilation for MixSIAR itself; dependencies such as rjags and MCMCpack do contain native code. This metadata does not guarantee that all future current dependency versions work unchanged with the 2020 MixSIAR release. Keep a validated dependency lock/manifest for reproducibility.

[R licensing](https://www.r-project.org/Licenses/) identifies R as GPL-2 | GPL-3, with component-specific notices. [JAGS official homepage](https://mcmc-jags.sourceforge.io/) identifies GPL version 2 and conditional redistribution rights. rjags is [GPL-2](https://cran.r-project.org/web/packages/rjags/index.html); MixSIAR is GPL-3. Preserve license and copyright notices; audit each redistributed dependency's license. Prefer downloading the unmodified official installers at user request. If distributing cached binaries with the app, include the applicable license texts and arrange corresponding source distribution/offer according to the exact licenses; source links alone should not be assumed to satisfy every redistribution condition.

Official matching source locations:

- [R 4.5.3 source](https://cran.r-project.org/src/base/R-4/R-4.5.3.tar.gz)
- [JAGS 4.3.2 source directory](https://sourceforge.net/projects/mcmc-jags/files/JAGS/4.x/Source/)
- [JAGS 4.3.2 source tarball](https://sourceforge.net/projects/mcmc-jags/files/JAGS/4.x/Source/JAGS-4.3.2.tar.gz/download)
- [MixSIAR upstream](https://github.com/brianstock/MixSIAR)
- [CRAN rjags source/archive](https://cran.r-project.org/web/packages/rjags/index.html)

## Research access notes

Used the local research skill and agent-browser guide. The dedicated session was `runtime-research-7c5ff8511c2c`; the first raw GitHub read failed with remote connection reset 10054, so research continued using primary-source web fetches and read-only HTTPS requests. SourceForge source endpoints intermittently returned Cloudflare 403; some direct mirrors returned HTML or HTTP downgrade redirects and were not accepted as executable downloads. The successful download followed the official HTTPS mirror redirect, returned MZ bytes, and passed the published SHA1 cross-check. The agent-browser session was closed.
