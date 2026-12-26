"""The PDF editor's engine: changes a PDF without rebuilding the rest of it.

What is on a page is read from its own drawing instructions (:mod:`content`),
put together into lines and paragraphs a person recognises (:mod:`blocks`), and
changed by taking out exactly those letters and drawing the new ones
(:mod:`edit`), in the PDF's own font when it has the letters (:mod:`fonts`).
Marks (shapes, notes, signatures…) are ordinary PDF annotations
(:mod:`marks`), blacked-out parts really go (:mod:`redact`), and :mod:`build`
puts a whole document together from the editor's plan.

Everything here is plain blocking Python on bytes; the router runs it in a
thread.
"""


class PdfEdError(Exception):
    """Something the person can be told."""
