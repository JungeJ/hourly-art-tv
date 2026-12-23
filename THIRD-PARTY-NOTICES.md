# Third-party software

The [PolyForm Noncommercial License](LICENSE) covers this project's own code
only. The software below keeps its own license, and nothing in this project's
license limits the rights those licenses give you.

## In the TV app and the helper

- **hourly-art** by Erwin Junge: MIT License, see
  [LICENSE-hourly-art](LICENSE-hourly-art).
- **Cormorant Garamond** and **Inter** fonts: SIL Open Font License 1.1, see
  `OFL-Cormorant.txt` and `OFL-Inter.txt` next to the fonts.

## In the ready-made helper image only

The image `ghcr.io/jungej/hourly-art-tv` also contains separate programs, which
the helper runs but which aren't part of its code:

- **FFmpeg**, as built by Debian with GPL parts enabled, and **x265**: GNU
  General Public License, version 2 or later. They are unmodified Debian
  packages.
- **Debian** 12 base system: various licenses, including the GPL and LGPL.
- **Python**: PSF License. **Pillow**: MIT-CMU License.

License texts inside the image:

- Debian packages: `/usr/share/doc/<package>/copyright` and
  `/usr/share/common-licenses/`
- Python: `/usr/local/lib/python3.12/LICENSE.txt`
- Pillow: in its `dist-info` folder under `/usr/local/lib/python3.12/site-packages/`

### Source code

Every image has a list of the exact version of each Debian package in it, with
a link to download its source code free of charge from Debian's archive:

```sh
docker run --rm ghcr.io/jungej/hourly-art-tv cat /app/SOURCES.txt
```

If a link doesn't work, open an
[issue](https://github.com/JungeJ/hourly-art-tv/issues) and we'll help you get
the source code.
