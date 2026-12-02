# Documentation

Sphinx builds the reStructuredText pages in this directory into HTML using the
Furo theme. No LaTeX source, LaTeX renderer, or TeX installation is used. The left
sidebar follows the supplied Camera Setup document: introduction and advantages,
installation, ROS interfaces, tutorials, and hardware.

The demo stays at `https://henriktrom.github.io/MultiCamStudio/`; the documentation
is published at `https://henriktrom.github.io/MultiCamStudio/docs/`. Both are built
and deployed by the existing manual GitHub Pages workflow.

## Build the documentation

Use Python 3.11 or newer. From the repository root:

```sh
python3 -m venv .venv-docs
.venv-docs/bin/python -m pip install -r docs/requirements.txt
.venv-docs/bin/python -m sphinx -W --keep-going -b html docs docs/_build/html
.venv-docs/bin/python -m http.server 8000 --directory docs/_build/html
```

Open `http://localhost:8000`. Internal navigation, search, images, and the mobile
sidebar work in this preview. The interface link points to the parent of the published
documentation, so use the combined preview below to test it locally.

## Build the demo and docs together

Build the demo first: Vite clears its output directory on each build.

```sh
cd build/modules/MultiCamStudio/frontend
npm ci
npm run build:demo
cd ../../../..
.venv-docs/bin/python -m sphinx -W --keep-going -b html docs demo/dist/docs
.venv-docs/bin/python -m http.server 8000 --directory demo/dist
```

Open the demo at `http://localhost:8000/` and docs at
`http://localhost:8000/docs/`. Relative links also work under the GitHub project
prefix `/MultiCamStudio/`. Both the public demo and local application support
tutorial links to `?tab=camera`, `?tab=calibration`, and `?tab=record`.

## Documentation in the local GUI

`docker compose build` builds the same guide into the application image. Select
**Documentation** in the GUI sidebar, or open `http://localhost:5173/docs/` (use
your configured port). Pages, search, fonts, and images are served locally and
work without internet access. **Return to MCCS** opens the local GUI; tutorial
workspace links open its corresponding tab.

The Docker development target also bundles the guide and proxies `/docs` through
Vite. Rebuild the image after editing documentation sources. For development
outside Docker, build the frontend, then run this from the repository root:

```sh
.venv-docs/bin/python -m sphinx -W --keep-going -b html -t local-gui docs build/modules/MultiCamStudio/frontend/dist/docs
```

The backend serves `dist/docs` by default. `MCCS_DOCS_DIR` can point to another
HTML build directory, including when Vite is used with the local backend. Docker
builds documentation during the image build, with no Sphinx dependency or build
step at application startup.

## Edit pages and add images

Edit `.rst` pages and their `toctree` entries to change the section menu. Put
figures in `docs/images` using the filenames in [the image list](images/README.md).
The existing optional figure references render automatically when the files are
present. Missing planned figures are omitted, so the first build has no broken
images or missing-image warnings. Captions and alt text are already written in
the relevant pages.

SVGs are embedded directly as images. No SVG-to-PDF conversion is required. If
an SVG references other files, embed those resources in the SVG before adding it.

The local `optional_figure` Sphinx extension only handles this optional-asset
behavior; the content is ordinary reStructuredText. After adding or replacing
images, rebuild. Use `-E -a` with the build command if you need a completely fresh
read of all sources.

## Publish

Commit and push the source and any public images. In repository **Settings →
Pages**, select **GitHub Actions**, then run **Deploy demo and documentation to
GitHub Pages** from Actions on the desired branch. Publication remains manual.
The workflow fails on Sphinx warnings and publishes one combined artifact, so
the demo and docs cannot overwrite each other's Pages deployment.

## Browser checks

With the combined output built, run `docs/browser.test.mjs` in a Playwright/Chrome
environment with `MCCS_TEST_DIST` pointing to `demo/dist` and a writable
`/artifacts` directory. It checks generated links and images under the GitHub
project prefix, desktop and mobile section navigation, search, tutorial demo
tabs, and the link back from the demo. Screenshots are saved in `/artifacts`.
