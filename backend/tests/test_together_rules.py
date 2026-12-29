"""What belongs to a trip, an event or a person: the rules (app/together/rules.py),
with the cases that are easy to get wrong. No database, no model."""
from __future__ import annotations

from datetime import date

import pytest

from app.together import rules as R


def trip(title="Bali trip", start=date(2027, 3, 12), end=date(2027, 3, 19), places=(("Ubud", "Indonesia", -8.5069, 115.2625),), **kw):
    return R.TripFacts(title=title, start=start, end=end, spots=[R.Spot(*p) for p in places], **kw)


def mail(subject, body="", *, sender="hello@example.com", name="", to=(), sent=date(2027, 1, 10), bulk=False):
    return R.Mail(subject, body, name, sender, tuple(to), sent, bulk)


# ------------------------------------------------------------------ names


@pytest.mark.parametrize(
    ("title", "want"),
    [("Bali trip 2027", "bali"), ("Our trip to New Zealand!", "new zealand"), ("Family holiday", ""), ("Weekend away", ""), ("Summer 2027", ""), ("Zoë's 40th in São Paulo", "zoe s 40th in sao paulo")],
)
def test_what_a_title_says(title, want):
    assert R.core(title) == want


def test_places_that_are_ordinary_words_need_their_country():
    t = trip("Family holiday", places=(("Nice", "France", 43.7, 7.26),))
    assert t.names == []
    assert t.called(R.norm("Such a nice day")) is None
    assert t.called(R.norm("Hotel in Nice, France")) == "Nice"


def test_whole_words_only():
    t = trip("Rome", places=(("Rome", "Italy"),))
    assert t.called(R.norm("The Romeo and Juliet tickets")) is None


# ------------------------------------------------------------------- days


def test_days_are_read_as_people_write_them():
    sent = date(2027, 1, 10)
    assert R.days_in("12–19 March 2027", sent) == [(date(2027, 3, 12), date(2027, 3, 19))]
    assert R.days_in("from March 12 to 19", sent) == [(date(2027, 3, 12), date(2027, 3, 19))]
    assert R.days_in("on Fri 12 March", sent) == [(date(2027, 3, 12),) * 2]
    # A weekday that doesn't agree: not certain, so not read.
    assert R.days_in("on Mon 12 March 2027", sent) == []


@pytest.mark.parametrize(("a", "b", "want"), [((2027, 3, 12), (2027, 3, 19), "12–19 Mar"), ((2027, 3, 28), (2027, 4, 2), "28 Mar – 2 Apr"), ((2027, 3, 12), None, "12 Mar")])
def test_spans_read_well(a, b, want):
    assert R.span_text(date(*a), date(*b) if b else None) == want


# --------------------------------------------------------------- trip mail


def test_a_booking_number_is_certain_even_in_a_newsletter():
    t = trip(refs=R.usable_refs(["QX7K2P"]))
    v = R.judge_trip_mail(t, mail("Your receipt", "Ref qx7k2p. Thanks!", bulk=True))
    assert v == R.sure("Has booking number QX7K2P")


def test_booking_numbers_worth_looking_for():
    assert R.usable_refs(["QWERTY", "ABC", "Marriott", "2027", "2027-03-12", "HM-99 1234", "123456"]) == ["QWERTY", "HM-99", "123456"]
    # All letters: only as capitals, or "family" would be in every email.
    assert R.find_ref(["FAMILY"], "the whole family is coming") is None
    assert R.find_ref(["123456"], "tel 01234567") is None


def test_a_flight_on_its_day():
    t = trip(flights=[R.Flight("qf43", "QF43", date(2027, 3, 12))])
    assert R.judge_trip_mail(t, mail("E-ticket", "QF 43 departs 12 March 2027 at 10:05")) == R.sure("Flight QF43 on 12 Mar")
    # The same flight on another day is another trip.
    assert R.judge_trip_mail(t, mail("E-ticket", "QF 43 departs 12 June 2027 at 10:05")) is None


def test_a_booking_there_and_then():
    body = "Your stay at Green Villa, Ubud.\nCheck-in: 12 March 2027\nCheck-out: 19 March 2027\n"
    assert R.judge_trip_mail(trip(), mail("Booking confirmation", body, bulk=True)) == R.sure("Booked for 12–19 Mar")


def test_a_booking_for_the_days_that_says_no_place_only_might():
    body = "Check-in: 12 March 2027\nCheck-out: 19 March 2027\n"
    v = R.judge_trip_mail(trip(), mail("Booking confirmation", body))
    assert v is not None and not v.sure
    # Kennels for other days: nothing.
    body = "Check-in: 2 April 2027\nCheck-out: 9 April 2027\n"
    assert R.judge_trip_mail(trip(), mail("Booking confirmation", body)) is None


@pytest.mark.parametrize(
    "m",
    [
        mail("Ubud from $499!", "Fly to Bali and Ubud between 12 March 2027 and 19 March 2027. Book now.", bulk=True),
        mail("10 best beaches in Bali", "Ubud, Canggu and more. Your itinerary for the perfect week, 12 March to 14 March.", bulk=True),
        mail("Bali: your weekly travel ideas", "", bulk=True),
    ],
)
def test_newsletters_that_name_the_place_never_belong(m):
    assert R.judge_trip_mail(trip(), m) is None


def test_someone_writing_about_it():
    t = trip(people={"mia@example.com": "Mia"})
    assert R.judge_trip_mail(t, mail("Bali!!", "Can't wait", sender="mia@example.com")) == R.sure("About Bali, with Mia")
    v = R.judge_trip_mail(t, mail("Bali", "You should see the rice terraces", sender="lou@example.com"))
    assert v is not None and not v.sure
    # The place somewhere in a long email about something else.
    assert R.judge_trip_mail(t, mail("Minutes", "Tom is back from Bali. Next item: parking.", sender="lou@example.com")) is None


def test_the_quoted_email_underneath_doesnt_count():
    m = mail("Lunch?", "Does Thursday suit you for lunch at the usual place?\n\nOn 3 Jan 2027, Lou wrote:\n> Ubud from 12 March to 19 March")
    assert R.judge_trip_mail(trip(), m) is None


def test_two_trips_to_the_same_city():
    spring = trip("Tokyo", date(2027, 3, 12), date(2027, 3, 19), (("Tokyo", "Japan"),), others=[(date(2027, 10, 1), date(2027, 10, 9))])
    autumn = trip("Tokyo again", date(2027, 10, 1), date(2027, 10, 9), (("Tokyo", "Japan"),), others=[(date(2027, 3, 12), date(2027, 3, 19))])
    booked = mail("Booking confirmation: Tokyo", "Check-in: 1 October 2027\nCheck-out: 9 October 2027")
    assert R.judge_trip_mail(spring, booked) is None
    assert R.judge_trip_mail(autumn, booked).sure
    # No days: the first trip there that ends after it was written.
    winter = mail("Tokyo tips", "", sent=date(2027, 1, 10))
    summer = mail("Tokyo tips", "", sent=date(2027, 6, 10))
    assert R.judge_trip_mail(spring, winter) and not R.judge_trip_mail(autumn, winter)
    assert R.judge_trip_mail(autumn, summer) and not R.judge_trip_mail(spring, summer)


# ----------------------------------------------------- trip: other things


def ev(title, location="", first=date(2027, 3, 13), last=None, **kw):
    return R.Event(title, location, first, last or first, **kw)


def test_events_on_a_trip():
    t = trip(booked=[R.Booked("Green Villa", "Booking.com", "12 Monkey Forest Road, Ubud")], user_ids={"u-mia": "Mia"})
    assert R.judge_trip_event(t, ev("Cooking class", "Ubud market")).sure
    assert R.judge_trip_event(t, ev("Dinner", "12 Monkey Forest Road")).why == "At Green Villa"
    # At home meanwhile: the plumber, and the weekly meeting.
    assert R.judge_trip_event(t, ev("Plumber")) is None
    assert R.judge_trip_event(t, ev("Team meeting", repeats=True, people=frozenset({"u-mia"}))) is None
    assert not R.judge_trip_event(t, ev("Massage", people=frozenset({"u-mia"}))).sure
    # Before it: named, so it might; a year before: no.
    assert not R.judge_trip_event(t, ev("Bali packing night", first=date(2027, 3, 5))).sure
    assert R.judge_trip_event(t, ev("Bali dinner", first=date(2026, 3, 5))) is None


def test_tasks_and_notes_and_files():
    t = trip()
    made = date(2027, 1, 5)
    assert R.judge_trip_task(t, "Bali: buy sunscreen", "", [], "", date(2027, 3, 1), made).sure
    assert R.judge_trip_task(t, "Buy sunscreen", "", [], "Bali", None, made).why == "On your Bali list"
    assert R.judge_trip_task(t, "Buy sunscreen", "", [], "", date(2027, 3, 1), made) is None
    assert R.judge_trip_task(t, "Sort the Bali photos", "", [], "", date(2027, 6, 1), made) is None
    assert R.judge_trip_text(t, "Bali 2027 visa", "", made).sure
    assert R.judge_trip_text(t, "Bali 2024 photobook", "", made) is None
    assert not R.judge_trip_text(t, "Ideas", "Ubud on 13 March: rice terraces", made).sure
    assert R.judge_trip_text(t, "Ideas", "Someday Ubud", made) is None


def test_places_near_a_destination():
    t = trip()
    assert R.judge_trip_place(t, "Warung", "", "", -8.51, 115.26).sure
    assert R.judge_trip_place(t, "Opera House", "Sydney", "", -33.85, 151.21) is None
    assert R.judge_trip_place(t, "Airport cafe", "", "Bali", -33.85, 151.21).why == "On your Bali list"


def test_what_was_paid():
    t = trip(booked=[R.Booked("Green Villa", "Green Villa", "", 84000, "AUD")])
    assert R.judge_trip_payment(t, "GREEN VILLA UBUD", "", -84000, "AUD", date(2027, 1, 3)).sure
    assert not R.judge_trip_payment(t, "Green Villa", "", -2500, "AUD", date(2027, 3, 14)).sure
    assert R.judge_trip_payment(t, "Woolworths", "", -84000, "AUD", date(2027, 1, 3)) is None


# ----------------------------------------------------------------- events


def event(title, location="", first=date(2027, 1, 14), **kw):
    return R.EventFacts(title, location, first, first, **kw)


def test_an_event_with_a_one_word_title():
    e = event("Dentist")
    # The word alone, whoever wrote it, says nothing.
    assert R.judge_event_mail(e, mail("Dentist", "Have you found a good dentist yet?")) is None
    assert R.judge_event_text(e, "Find a new dentist", None, date(2027, 1, 10)) is None
    # With its day it's worth asking; confirmed for its day, it's sure.
    assert not R.judge_event_mail(e, mail("Your dentist", "See you on 14 January 2027")).sure
    assert R.judge_event_mail(e, mail("Dentist: appointment confirmed", "Thursday 14 January 2027, 9:30")) == R.sure("Booked for 14 Jan")
    assert not R.judge_event_text(e, "Call the dentist", date(2027, 1, 13), date(2027, 1, 10)).sure


def test_an_event_with_a_real_title():
    e = event("Emma's swimming gala", "Leisure Centre, High Street", guests={"mia@example.com": "Mia"})
    assert R.judge_event_mail(e, mail("Emma's swimming gala", "On 14 January, doors at 6")).sure
    assert R.judge_event_mail(e, mail("Parking", "At the Leisure Centre on Thursday 14 January")).sure
    assert R.judge_event_mail(e, mail("Emma's swimming gala", "What shall we bring?", sender="mia@example.com")).why == "Same title, with Mia"
    assert not R.judge_event_mail(e, mail("Emma's swimming gala", "What shall we bring?")).sure
    # Last year's.
    assert R.judge_event_mail(e, mail("Emma's swimming gala", "See you on 16 January 2026", sent=date(2026, 1, 10))) is None
    assert R.judge_event_text(e, "Sign form for Emma's swimming gala", None, date(2027, 1, 2)).sure
    assert R.judge_event_text(e, "Emma's swimming gala", date(2026, 1, 16), date(2026, 1, 2)) is None


# ----------------------------------------------------------------- people


def test_people_by_name():
    sam = R.PersonFacts("Sam Lee", first_names={"sam": 1})
    assert R.judge_person_text(sam, "Call Sam Lee back").sure
    assert not R.judge_person_text(sam, "Ask Sam about the ladder").sure
    assert R.judge_person_text(sam, "Samsung warranty") is None
    # Two Sams: it could be either.
    assert R.judge_person_text(R.PersonFacts("Sam Lee", first_names={"sam": 2}), "Ask Sam about the ladder") is None
    # A name that's also a word.
    assert R.judge_person_text(R.PersonFacts("Will Hart", first_names={"will": 1}), "Will it rain?") is None
    assert R.judge_person_text(R.PersonFacts("May Chen"), "Pay by 3 May") is None
