"""Getting back in after forgetting your password.

Three ways, and the page that offers them (``/forgot-password``) only shows
the ones that work here:

* **a link from whoever runs this Promptly** (:mod:`.links`): an admin makes
  it, it works once, for a day, and the person picks a password of their own;
* **another device they're still signed in on** (:mod:`.asks`): the page shows
  a short code, that device shows the same one and asks yes or no;
* **an email**, when the server can send one and they gave an address
  (``auth/reset_link.py``).

All of them end in :func:`.core.choose_password`. None touches the password
vault, which has a password of its own that nobody can get back for anyone.
"""
