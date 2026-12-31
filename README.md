<p align="center"><img src="tv/icon.png" width="220" alt="Hourly Art icon: a framed sunset under a gallery spotlight"></p>

# Hourly Art for Samsung TVs

Turn a Samsung TV into a quiet gallery wall. Every hour it shows a different
artwork from the Met, the Rijksmuseum, the Cleveland Museum of Art, the Van
Gogh Museum or the National Gallery of Art in Washington, with a small museum
label and a clock.

> **Based on an original idea by Erwin Junge.** This app builds on
> [**hourly-art**](https://github.com/ErwinJunge/hourly-art), which shows
> hourly museum art on a KDE Plasma desktop. The concept, the first four
> collections, the content filters and the image analysis come from that
> project. Please keep this credit if you build on this one.

| Blurred surround | Gallery mat |
|---|---|
| ![The Triumph of Mordecai on a blurred surround, with label and clock](docs/blur.jpg) | ![The Jewish Bride on a charcoal gallery mat, with label and clock](docs/mat.jpg) |
| Jean François de Troy, *The Triumph of Mordecai*. The Met | Rembrandt, *The Jewish Bride*. Rijksmuseum |

**Contents:** [Features](#features) · [Choose a mode](#choose-a-mode) ·
[Install the helper](#part-1-install-the-4k-helper-optional) ·
[Install the TV app](#part-2-install-the-tv-app) ·
[Using it](#using-it) · [Configuration](#helper-configuration) ·
[Troubleshooting](#troubleshooting) · [How it works](#how-it-works) ·
[Development](#development) · [License and credits](#license-and-credits)

## Features

- **Real 4K**, with a small helper on a Raspberry Pi, or **HD with no extra
  hardware**.
- **Never cropped.** Each work is shown whole. The space around it is a
  blurred enlargement of the work, a gallery mat or a solid colour.
- **Six sources**, which you can narrow down to paintings, prints or a single
  museum.
- **A museum label** that fades away, and a clock you can turn off. Their
  text adapts to how light the artwork is underneath.
- **Choose what you see:** by museum, and by type of art, such as landscapes,
  portraits or still lifes.
- **Or pick one yourself:** a catalogue with previews of thousands of works, which you can
  search by title or artist.
- **Everything on the remote:** collection, type of art, interval (15 minutes
  to 6 hours), surround, label and clock.
- **Filters** for nudity (always on) and religious scenes (optional).

## Choose a mode

| | Raspberry Pi · up to 4K | This TV only · HD |
|---|---|---|
| Resolution | 3840×2160 | 1920×1080 |
| Needs | An always-on computer with Docker | Nothing but the TV |
| Install | Parts 1 and 2 | Part 2 only |

Samsung TVs draw app graphics at HD, but play video at full 4K. The helper
therefore turns each artwork into a short 4K video that the TV pauses on.
You can switch modes at any time in the app's settings.

### Compatibility

- **TV:** developed and tested on a Samsung Q95T (2020, Tizen 5.5). The app
  declares Tizen 5.0 or newer, so 2019 and later models may work, but no
  others have been tested. Reports are welcome.
- **Helper:** tested on a Raspberry Pi 5. Another computer that runs Docker
  should work too.
- **HD mode is new.** It works on the Q95T, but it hasn't been tested for long
  periods or on other TVs yet.

## Part 1: Install the 4K helper (optional)

Skip this part if you only want HD mode.

You need a Raspberry Pi with a 64-bit system, or another always-on computer,
on the same network as the TV, with [Docker Engine and the Compose
plugin](https://docs.docker.com/engine/install/debian/) and about 2 GB of free
space for cached artworks.

1. On the Pi, download the settings file and start the helper. Docker
   downloads the ready-made image. Add `sudo` before
   `docker` if your user isn't in the `docker` group:

   ```sh
   mkdir hourly-art-tv
   cd hourly-art-tv
   curl -fLO https://raw.githubusercontent.com/JungeJ/hourly-art-tv/main/docker-compose.yml
   docker compose up -d
   ```

2. Set your time zone: change `TZ` in `docker-compose.yml`, for example to
   `Europe/Amsterdam`, then run `docker compose up -d` again.
3. Follow its progress with `docker compose logs -f`. The first start takes
   several minutes, because requests to the museums are deliberately spaced
   out.
4. Open `http://<pi-address>:8095/` in a browser. You should see what the TV
   will show. `hostname -I` on the Pi prints its address.
5. Give the Pi a fixed address with a DHCP reservation in your router, so the
   TV can always find it.

> **Keep the helper on your home network.** It has no password, so don't
> forward its port to the internet.

## Part 2: Install the TV app

The app isn't in Samsung's store, so it has to be signed with a free Samsung
certificate of your own, which only works for your TVs. There are two ways:

- **With an installer app.** Each [release](https://github.com/JungeJ/hourly-art-tv/releases/latest)
  has a ready-made `HourlyArt.wgt`. It is unsigned, so use a tool that signs
  it for your TV, such as [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung)
  or [TizenBrew Installer](https://github.com/reisxd/TizenBrewInstaller). These
  are community tools, not made by Samsung or by this project, and this route
  hasn't been tested with Hourly Art yet. Then continue with [step 7](#7-first-start).
- **With Samsung's own tools**, as described below. This is how the app was
  developed and tested. You do it once.

You need a Windows, macOS or Linux computer on the same network as the TV,
and a free Samsung account.

### 1. Install the tools

Install [Tizen Studio](https://developer.tizen.org/development/tizen-studio/download).
In its **Package Manager**, under *Extension SDK*, also install:

- **Samsung TV Extensions** (called *TV Extensions* in some versions)
- **Samsung Certificate Extension**

Samsung's [installation guide](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html)
has more detail. The commands below use `tizen` and `sdb`. Add these two
folders inside your Tizen Studio folder to your `PATH`: `tools/ide/bin` and
`tools`.

### 2. Turn on developer mode on the TV

1. Open **Apps** on the TV and press `1` `2` `3` `4` `5`. If your remote has
   no number keys, its **123** button opens an on-screen number pad.
2. Switch **Developer mode** on and enter the IP address of your *computer*.
3. Restart the TV: hold the power button until it switches off and on again.

See also Samsung's [TV device guide](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html).

### 3. Connect to the TV

Find the TV's IP address in its network settings, then run:

```sh
sdb connect <tv-address>
sdb devices
```

The TV should be listed as `<tv-address>:26101` with the state `device`.

### 4. Create a certificate

1. In Tizen Studio, open *Tools → Certificate Manager* and click **+**.
2. Choose **Samsung**, then **TV**, and give the profile a name.
3. Sign in with your Samsung account when asked.
4. Make sure your TV's **DUID** is in the list; it's filled in when the TV is
   connected. The *Public* privilege level is enough.

Back up the certificate: you need the same one to update the app later.
Samsung explains each step in its
[certificate guide](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html).

### 5. Get the code and set the Pi's address

```sh
git clone https://github.com/JungeJ/hourly-art-tv.git
```

If you use the helper, open `tv/main.js` and set `DEFAULT_HELPER` near the
top to your Pi's address, for example `"http://192.168.1.50:8095"`. You can
also skip this and type the address on the TV later. Left empty, the app
starts in HD mode.

### 6. Build and install

Use **full paths** for the folders: `tizen` doesn't resolve them from where
you are. Create the `build` folder first.

```sh
tizen package -t wgt -s <certificate-profile> -o <full-path>/hourly-art-tv/build -- <full-path>/hourly-art-tv/tv
```

This creates `Hourly Art.wgt` in `build`. Rename it to `HourlyArt.wgt`,
because the installer can trip over the space, and install it:

```sh
tizen install -n HourlyArt.wgt -s <tv-address>:26101 -- <full-path>/hourly-art-tv/build
tizen run -p HrlyArt4K0.HourlyArt -s <tv-address>:26101
```

You can also import the `tv` folder in Tizen Studio as a Tizen project and
choose *Run As → Tizen Web Application*.

### 7. First start

- **Without the helper:** the app starts in HD mode. The first artwork can
  take a few minutes while the TV gathers the list of works.
- **With the helper:** if you set its address in step 5, the first artwork
  appears once the Pi has one ready. Otherwise press ▲, set **Artwork from**
  to **Raspberry Pi**, then go down to **Raspberry Pi address**, press OK,
  type it (for example `192.168.1.50`; the port is added for you) and choose
  **Done**.

### 8. Make it feel like Ambient Mode

An app can't replace Samsung's Ambient Mode, but it can come close. Menu
names differ between models:

- **Pin it:** add Hourly Art to the home bar from *Apps*.
- **Start with the TV:** turn on *Settings → General → Smart Features →
  Autorun Last App*.
- **Keep the TV on:** turn off *Settings → General → Eco Solution → Auto
  Power Off*, or the TV switches off after some hours without a key press.

The app turns off the TV's screensaver while it runs. Keep that in mind on an
**OLED** TV, where a still image shown for hours can cause burn-in.

## Using it

| Key | What it does |
|---|---|
| OK, Info or red | Show or hide the label |
| ▶ or channel up | Next artwork |
| ▲ | Open the settings |
| ▼ | Open the catalogue and choose an artwork |
| Back | Close the settings, or leave the app |

In the catalogue, move with the arrow keys and press OK to show an artwork. Go
up from the first row to choose a collection or type of art; this doesn't
change what the hourly rotation shows. With the Pi, a work that isn't cached
yet is shown in HD first, until its 4K version is ready. A chosen artwork stays for at least half
the interval, then the rotation continues.

To **search**, go up from the first row to **Search**, press OK, type words from
the title or the artist's name, such as `night watch` or `monet`, and choose
**Done**. A new search looks through every collection; you can narrow it down
with the collection and type of art. Searching all museums can take a while, so
results appear as they come in. To see everything again, empty the search.
Museums mostly list English titles.

In the settings, ▲ ▼ choose a row and OK opens its list of choices. ◀ ▶ step
through them without opening the list.

| Setting | Choices |
|---|---|
| Artwork from | Raspberry Pi (up to 4K), or this TV only (HD) |
| Collection | See [Collections](#collections) |
| Type of art | See [Types of art](#types-of-art) |
| Religious scenes | Show or hide |
| Brightness | See [Brightness](#brightness) |
| Artwork label | How long it stays after a change, always or off |
| Clock | On or off |
| New artwork every | 15 or 30 minutes, 1, 2, 3 or 6 hours |
| Around the artwork | Blurred artwork, gallery mat or solid colour |
| Raspberry Pi address | Press OK to edit, then Done to save. Add a port only if it isn't 8095 (hidden in HD mode) |

### Brightness

TV apps can't read the TV's light sensor or change its backlight, as Samsung's
Ambient Mode does. Instead, **Brightness** softens the picture itself: Bright,
Soft, Calm or Dim. **Follows the time of day** is the default: Soft from 9:00,
Calm from 17:00 and Dim from 22:00.

### Collections

| Collection | Contains |
|---|---|
| Everything | All eight sources, each with an equal share |
| Paintings | The Met, Rijksmuseum, Cleveland, Van Gogh Museum and National Gallery of Art |
| Modern art | Paintings from 1900 on, from the National Gallery of Art in Washington and Cleveland |
| Vintage posters | 231 posters from 1878 to 1929, chosen by hand from the Rijksmuseum, the National Gallery of Art and Cleveland |
| Met · European paintings | The Met's European Paintings department |
| Rijksmuseum paintings | Paintings with a public-domain image |
| Cleveland Museum of Art | Paintings from all cultures, released as CC0 |
| Van Gogh Museum | Paintings by Vincent van Gogh |
| Prints | Japanese and European prints |
| Japanese woodblock prints | Hokusai, Hiroshige, Kiyonaga, Harunobu, Kuniyoshi and Kiyochika (the Met) |
| European prints | Dürer, Rembrandt, Piranesi, Goya, Whistler and Canaletto (the Met) |

In the prints, every artist gets an equal turn. Portrait-format works are
skipped, except Van Gogh's, modern art and posters, which hang on the gallery mat.

**Modern art** is mostly from before about 1930: Modigliani, Franz Marc, Juan
Gris, Kirchner, Henri Rousseau, late Monet and others. Later artists are
usually still in copyright, so museums can't release their work. Washington's
part is a fixed selection of 138 paintings, without nudes, formal portraits
and imitations.

### Types of art

**Type of art** narrows down the chosen collection:

| Type | How it is found |
|---|---|
| Landscapes | Subject tags at the Met, genres at the Van Gogh Museum, words in the title at the Rijksmuseum and in Cleveland, and by hand for the National Gallery of Art and the posters |
| Sea and ships | The same |
| Portraits | The same |
| Still lifes and flowers | The same |
| Cities and buildings | The same |
| Animals | The same, but mostly by title at the Met |

The museums don't label everything, so some works are missed and now and then
one doesn't belong. The first time you choose a type, finding the works can
take a few minutes. Some combinations are small: the Van Gogh Museum has only
a handful of animal paintings, so those repeat sooner. If a collection has no
works of a type at all, the settings panel says so.

### Filters

The filters rely on museum tags, subject codes and keywords. They catch most
nudity and religious scenes, but **not everything**.

## Helper configuration

Set these in `docker-compose.yml` and run `docker compose up -d`. Choices made
on the TV are saved in `data/settings.json` and take precedence.

| Variable | Default | Meaning |
|---|---|---|
| `TZ` | `Etc/UTC` | Time zone for changes on the hour |
| `INTERVAL_MINUTES` | `60` | 15, 30, 60, 120, 180 or 360 |
| `SURROUND` | `blur` | `blur`, `mat` or `solid` |
| `COLLECTION` | `all` | `all`, `paintings`, `modern`, `posters`, `met-paintings`, `rijks`, `cleveland`, `vangogh`, `prints`, `japanese` or `european` |
| `SUBJECT` | `all` | `all`, `landscapes`, `sea`, `portraits`, `stilllife`, `city` or `animals` |
| `RELIGIOUS` | `show` | `show` or `hide` |
| `MIN_WIDTH` | `2880` | Skip landscape images narrower than this |
| `CROP_THRESHOLD` | `0` | Share of a work that may be cropped to fill the screen; 0 never crops |
| `KEEP` | `168` | Number of artworks to cache |
| `ENCODE_CRF` | `14` | Video quality; lower is better and larger |

To use another port, change the first number in `"8095:8080"`, and include the
new port in the address on the TV.

## Updating

- **Helper:** in its folder, run `docker compose pull`, then
  `docker compose up -d`. The `data` folder is kept.
- **Helper installed before the ready-made image existed:** first replace
  `docker-compose.yml` with the new one, and set your time zone in it again.
- **TV app:** run `git pull`, then repeat [step 6](#6-build-and-install) with
  the same certificate.

## Troubleshooting

| Problem | Try this |
|---|---|
| "Can't reach the Raspberry Pi" | Open `http://<pi-address>:8095/api/status` on another device. If that works, correct the address in the settings (▲). If not, check `docker compose ps` and `docker compose logs`. |
| `address already in use` when starting the helper | Another service uses port 8095. Choose another port, as described above. |
| "Can't reach the museums" in HD mode | Check the TV's internet connection. The app keeps trying. |
| A new collection shows nothing yet | Gathering a list of works can take a few minutes. `/api/status` shows what the helper is doing. |
| The picture looks soft in 4K mode | The TV couldn't play the 4K video and shows an HD image instead. Look for `4K video failed` in the [console](#debugging-on-the-tv). |
| `sdb connect` fails | Check that the TV is fully on, that both devices are on the same network, and that developer mode has your computer's *current* address. |
| Installation fails with a certificate error | The certificate must include this TV's DUID. If the app was signed with another certificate before, remove it from the TV first. |
| The app is gone after a TV update | Install it again. |

## How it works

```
 museums ──► helper (Raspberry Pi) ──► 4K video ──► TV app      4K mode
 museums ─────────────────────────────────────────► TV app      HD mode
```

1. **List.** Each source's works are listed and refreshed weekly.
2. **Pick.** A random work is chosen and checked for rights, content, shape
   and size.
3. **Compose.** The work is drawn whole on a 16:9 canvas with its surround,
   and measured for how light it is under the label and clock.
4. **Show.** In 4K mode the frame becomes a 2-second HEVC video, which the TV
   plays on its video plane and pauses. In HD mode the TV draws the frame.

The next artwork is prepared in advance. If the museums can't be reached, the
helper falls back on its cache.

| Path | What it is |
|---|---|
| `helper/server.py` | Web server, schedule, cache and settings |
| `helper/sources.py` | Museum sources and content filters |
| `helper/frames.py` | Frame composition and video encoding |
| `tv/main.js` | The TV app: display, remote and settings |
| `tv/local.js` | HD mode: the sources and composition, on the TV |
| `tv/nga.js` | The modern paintings from the National Gallery of Art |
| `tv/posters.js` | The vintage posters |
| `tools/make_nga_list.py` | Makes that list from the gallery's open data |
| `tools/make_icon.py` | Draws the app icon |

### Helper API

| Request | Result |
|---|---|
| `GET /api/current` | The current artwork, or 503 while the first is prepared |
| `POST /api/next` | Skip to the next artwork |
| `GET /api/catalogue?collection=&subject=` | IDs of the works to choose from |
| `GET /api/catalogue?...&search=` | Only the works with these words in the title or artist's name |
| `GET /api/work?id=` | Title, artist and preview of one work |
| `POST /api/show` | Show a chosen work: `{"id": "..."}` |
| `GET` or `POST /api/settings` | Read or change the settings |
| `GET /api/status` | What the helper is doing |

## Development

To build the image yourself, download the whole project and run:

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

To run the helper without Docker you need Python 3.12 or newer and an `ffmpeg`
with libx265:

```sh
pip install -r helper/requirements.txt
DATA_DIR=./data PORT=8095 python helper/server.py
```

Then open <http://localhost:8095/>. The keyboard works like the remote: arrow
keys, Enter and Esc.

**Adding a museum:** write a function that lists its works and one that looks
up a single work in `helper/sources.py`, then add the source to `POOLS`,
`EXTRA_BUILDERS`, `subject_ids()`, `search_ids()` and `lookup()`, and to `COLLECTIONS` in
`helper/server.py`.
Do the same in `tv/local.js` for HD mode, and add its name in `tv/main.js`.
Please respect each museum's terms and space out your requests.

**The TV's browser is old:** Tizen 5.5 is based on Chromium 69, so avoid newer
JavaScript and CSS such as `?.`, `??`, `inset`, `clamp()` and flexbox `gap`.

**Never commit signing files.** Building adds `author-signature.xml` and
`signature1.xml` to `tv/`. They identify your certificate and are ignored by
git.

### Debugging on the TV

```sh
sdb -s <tv-address>:26101 shell 0 debug HrlyArt4K0.HourlyArt
sdb -s <tv-address>:26101 forward tcp:<port> tcp:<port>
```

The first command prints the port to use in the second. Then add
`localhost:<port>` under *Configure* on `chrome://inspect` in Chrome.

## License and credits

**Free for noncommercial use.** This app is available under the
[PolyForm Noncommercial License 1.0.0](LICENSE): you may use, change and share
it for any noncommercial purpose, as long as you pass on the license and its
notices. Commercial use isn't allowed. The source is public, but because of
this limit it isn't "open source" in the strict sense.

- **Original idea and code:** [hourly-art](https://github.com/ErwinJunge/hourly-art)
  by Erwin Junge. The parts that come from it stay under his
  [MIT License](LICENSE-hourly-art).
- **Samsung TV app and 4K helper:** [JungeJ](https://github.com/JungeJ),
  built with [Claude Code](https://claude.com/claude-code).
- **Fonts:** [Cormorant Garamond](tv/fonts/OFL-Cormorant.txt) and
  [Inter](tv/fonts/OFL-Inter.txt), SIL Open Font License.
- **Ready-made helper image:** also contains FFmpeg and x265 (GPL), Debian,
  Python and Pillow, each under its own license. See the
  [third-party notices](THIRD-PARTY-NOTICES.md) for the licenses and source code.

**These licenses don't cover the artworks.** They are downloaded from the
museums, under the museums' own terms:

- **The Met** and **[Cleveland Museum of Art](https://www.clevelandart.org/open-access)**:
  only works released as open access (CC0).
- **[National Gallery of Art](https://github.com/NationalGalleryOfArt/opendata)**:
  only images marked as open access (CC0).
- **[Rijksmuseum](https://data.rijksmuseum.nl/)**: only images marked as public domain.
- **Van Gogh Museum**: free for **non-commercial use only**; see its
  [terms](https://www.vangoghmuseum.nl/en/about/organisation/terms-and-conditions/use-and-permissions-of-collection-images).

This is an independent project. It isn't affiliated with or endorsed by
Samsung or any of these museums.
