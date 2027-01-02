<div align="center">

<img src="icons/sc-apps-krunner_zotero.svg" width="128" alt=""/>

# KRunner Zotero

**Find and open the papers in your [Zotero](https://www.zotero.org/) library straight from KDE Plasma's [KRunner](https://userbase.kde.org/Plasma/Krunner).**

[![Release](https://img.shields.io/github/v/release/tran-khoa/krunner-zotero)](https://github.com/tran-khoa/krunner-zotero/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/tran-khoa/krunner-zotero/ci.yml?label=CI)](https://github.com/tran-khoa/krunner-zotero/actions/workflows/ci.yml)
[![KDE Plasma 6](https://img.shields.io/badge/KDE%20Plasma-6-1d99f3)](https://kde.org/plasma-desktop/)
[![License](https://img.shields.io/github/license/tran-khoa/krunner-zotero)](LICENSE)

<img src="assets/screenshot.png" width="480" alt="KRunner listing papers from a Zotero library for the search “self-supervised”"/>

<a href="https://store.kde.org/p/2218889"><img src="assets/kde-store.svg" height="72" alt="Install from the KDE Store"/></a>

</div>

## Usage

Open KRunner (<kbd>Alt</kbd>+<kbd>Space</kbd>) and start typing. Press <kbd>Enter</kbd> to open the PDF of a paper in Zotero, or the item itself if it has no PDF.

- **Any words, any order:** `mirz continual` finds *Continual Learning* by Mirzadeh. You can leave words unfinished, but all of them have to match.
- **Any field:** title, authors, year, DOI, tags, collections, notes, abstract, and journal, conference or publisher.
- **Always up to date:** changes in Zotero are picked up the next time you open KRunner, even while Zotero is running.
- **Group libraries** are included, trashed items and feeds are not.

The plugin works on a copy of your Zotero database and never writes to the original.

## Installation

You need **KDE Plasma 6** (KDE Frameworks 6.5 and Qt 6.6 or newer). Plasma 5, and therefore Debian 12, is not supported.

The plugin is compiled on your computer, so **install the build dependencies first**. On Debian 13 and recent versions of Ubuntu:

```sh
sudo apt install git cmake extra-cmake-modules build-essential libkf6runner-dev libkf6i18n-dev libkf6kio-dev libkf6service-dev libkf6kcmutils-dev libkf6dbusaddons-bin nlohmann-json3-dev
```

<details>
<summary>Other distributions</summary>

You need CMake, a compiler with C++23 support (GCC 14 or newer), Extra CMake Modules, and the development packages of Qt 6 Base and the KDE Frameworks 6 KRunner, KIO and KConfig. `nlohmann_json` is downloaded during the build if it is not installed.

</details>

Then install the plugin in one of two ways:

- **From the [KDE Store](https://store.kde.org/p/2218889):** open *System Settings → Search → Plasma Search → Get New Plugins…*, search for *Zotero* and click *Install*.
- **From source:**

    ```sh
    git clone https://github.com/tran-khoa/krunner-zotero.git
    cd krunner-zotero
    ./install.sh
    ```

To show papers above other results, mark the plugin as a favorite in *System Settings → Search → Plasma Search*.

To remove the plugin, uninstall it in the same *Get New Plugins…* window, or run `./uninstall.sh` in the folder you installed it from.

## Troubleshooting

**No results?** If your Zotero data is not in `~/Zotero`, add its location to `~/.config/krunnerrc` and restart KRunner with `kquitapp6 krunner`:

```ini
[Runners][krunner_zotero]
zoteroPath=/path/to/zotero.sqlite
```

**Something else?** Follow the log while you search, and include it when you [open an issue](https://github.com/tran-khoa/krunner-zotero/issues):

```sh
journalctl --user -f _COMM=krunner
```

## Development

Build and run the tests, which also need `libqt6sql6-sqlite` on Debian and Ubuntu:

```sh
cmake -B build-test && cmake --build build-test --parallel && ctest --test-dir build-test --output-on-failure
```

## Credits

Inspired by [ZotHero](https://github.com/deanishe/zothero) for Alfred. Released under the [MIT License](LICENSE).

This is an independent project. It is not affiliated with or endorsed by Zotero or KDE. Zotero is a registered trademark of the Corporation for Digital Scholarship.
