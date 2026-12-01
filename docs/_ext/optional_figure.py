"""Render planned illustrations once their files are added to docs/images."""
from pathlib import Path

from docutils.parsers.rst.directives.images import Figure


class OptionalFigure(Figure):
    def run(self):
        env = self.state.document.settings.env
        images = (Path(env.srcdir) / "images").resolve()
        path = (images / self.arguments[0]).resolve()
        if not path.is_relative_to(images):
            return [self.state_machine.reporter.error(
                "optional-figure paths must stay inside docs/images", line=self.lineno)]
        # Track absent files too, so incremental builds notice when they appear.
        env.note_dependency(str(path))
        if not path.is_file():
            return []
        self.arguments[0] = "/images/" + path.relative_to(images).as_posix()
        return super().run()


def setup(app):
    app.add_directive("optional-figure", OptionalFigure)
    return {"version": "1.0", "parallel_read_safe": True, "parallel_write_safe": True}
