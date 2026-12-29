KRunner Zotero plugin
=====================
![GitHub License](https://img.shields.io/github/license/tran-khoa/krunner-zotero)
![GitHub Release](https://img.shields.io/github/v/release/tran-khoa/krunner-zotero)
![GitHub Actions Workflow Status](https://img.shields.io/github/actions/workflow/status/tran-khoa/krunner-zotero/ci.yml)
![GitHub top language](https://img.shields.io/github/languages/top/tran-khoa/krunner-zotero)
![Zotero version](https://img.shields.io/badge/Zotero-7-green?logo=zotero&logoColor=CC2936)
![KDE Plasma version](https://img.shields.io/badge/KDE%20Plasma-6-54a3d8?&logo=kde&logoColor=54a3d8)

Search through your [Zotero](https://www.zotero.org/) papers based on metadata as well as notes, tags, etc.,
via KDE Plasma's awesome [KRunner](https://userbase.kde.org/Plasma/Krunner).
Inspired by [ZotHero](https://github.com/deanishe/zothero).
<div align="center">
    <img src="./assets/screenshot.png" width="400"/>
</div>

## Requirements
KDE Plasma 6 (KDE Frameworks >= 6.5, Qt >= 6.6). Plasma 5 is not supported, so this does not build on e.g. Debian 12.

Build dependencies on Debian/Ubuntu:
```
sudo apt install git cmake extra-cmake-modules build-essential libkf6runner-dev libkf6i18n-dev libkf6kio-dev libkf6service-dev libkf6kcmutils-dev libkf6dbusaddons-bin nlohmann-json3-dev
```
`nlohmann-json3-dev` is optional, it is downloaded during the build if missing.

To run the tests (on Debian/Ubuntu, they also need `libqt6sql6-sqlite`):
```
cmake -B build-test && cmake --build build-test --parallel && ctest --test-dir build-test --output-on-failure
```

## Installation
1. Clone this repository
    ```
    git clone https://github.com/tran-khoa/krunner-zotero.git
    ```
2. Install the plugin
    ```
    cd krunner-zotero
    ./install.sh
    ```
3. (optional) Set plugin as favorite
    ```
    System Settings -> Search -> Plasma Search -> Configure -> Star the plugin
    ```
   
## Usage
Fire up KRunner and start typing anything.
The plugin will search through your Zotero library based on
- Title and short title
- Authors
- DOI
- Year
- Tags
- Collections
- Notes
- Abstract
- and the 'publisher' (or Journal Abbreviation, Conference Name, Proceedings Title, etc.)
