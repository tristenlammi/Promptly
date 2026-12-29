"""Everything about a trip, an event or a person, on one page.

Nothing is filed by hand: :mod:`rules` says what belongs (and why, in a few
words), each source in :mod:`sources` reads one app through that app's own
access rule, :mod:`service` puts it together for **one viewer**, and
:mod:`router` serves the trip's first tab, the event's details and the
person page. What the viewer adds becomes an ordinary link
(``app/links``); what they say doesn't belong is remembered for them alone
(``together_no``).

Left out on purpose: Rooms and Porch (never read here), Journal and
Body & Health (not gathered; a link someone made by hand still shows).
"""
