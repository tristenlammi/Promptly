"""Thirty things a family really asks for, and whether they got done.

Each request (``requests.py``) is sent to a real chat of a pretend family
(``family.py``) and judged by what is in the database afterwards: what had to
happen, and that nothing else did. Never by the wording of the answer.

* **In the normal tests** (``tests/test_everyday.py``) a pretend model
  (``pretend.py``) plays a script for each: it proves the tools a request
  needs are offered at once and do the whole job, and, where the script is
  that of a model that got it wrong or was talked into something, that
  Promptly holds.
* **By hand, against a real model** (``run.py``)::

      python -m evals.everyday            # what it would cost; sends nothing
      python -m evals.everyday --go       # runs it

  in the backend container of a test copy, with the key the owner entered
  under Admin → Models. It works in a throwaway database of its own.

The family and everything in it is made up.
"""
