"""HTML documentation for GitHub Pages and the local MCCS application."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).parent / "_ext"))

project = "MultiCam Control Studio"
author = "Henrik Trommer"
copyright = "2026, Henrik Trommer"
extensions = ["sphinx.ext.githubpages", "optional_figure"]
root_doc = "index"
exclude_patterns = ["_build", "README.md", "images/README.md"]
language = "en"
nitpicky = True

html_theme = "furo"
html_title = "MultiCam Control Studio documentation"
html_static_path = ["_static"]
html_css_files = ["custom.css"]
templates_path = ["_templates"]
html_show_sourcelink = False
html_show_sphinx = False
html_context = {"local_gui": tags.has("local-gui")}
html_sidebars = {
    "**": [
        "sidebar/brand.html",
        "sidebar/project-links.html",
        "sidebar/search.html",
        "sidebar/scroll-start.html",
        "sidebar/navigation.html",
        "sidebar/scroll-end.html",
    ]
}
html_theme_options = {
    "light_css_variables": {
        "color-brand-primary": "#315542",
        "color-brand-content": "#315542",
    },
    "dark_css_variables": {
        "color-brand-primary": "#9cc8ad",
        "color-brand-content": "#9cc8ad",
    },
}
