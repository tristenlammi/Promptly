import { describe, expect, it } from "vitest";
import { convert, countryOf, foreign, number, offsetAt, type Here, type Page } from "./convert";

const rates = { base: "EUR", date: "2026-12-23", rates: { USD: 1.1, AUD: 1.65, GBP: 0.85, JPY: 170, NZD: 1.8, SEK: 11, CAD: 1.5, CNY: 7.9 } };
const au: Here = { country: "AU", currency: "AUD", zone: "Australia/Brisbane", rates, now: new Date("2026-12-24T02:00:00Z") };
const us: Here = { ...au, country: "US", currency: "USD", zone: "America/New_York" };
const com: Page = { host: "shop.example.com", lang: "en" };
const to = (text: string, here = au, page = com) => convert(text, here, page)?.to;
const from = (text: string, here = au, page = com) => convert(text, here, page)?.from;

describe("numbers", () => {
  it("reads the ways they are written", () => {
    for (const [s, n] of [["1,234.50", 1234.5], ["1.234,50", 1234.5], ["1 234", 1234], ["12,5", 12.5], ["12.5", 12.5], ["1,234,567", 1234567], ["1.234", 1234], ["0.125", 0.125], ["1'234.5", 1234.5], ["40", 40]] as const) expect(number(s), s).toBe(n);
  });
});

describe("money", () => {
  it("is told in the person's own", () => {
    expect(to("$40")).toBe("A$60.00");
    expect(from("$40")).toBe("US$40.00");
    expect(convert("$40", au, com)?.note).toBe("Rate of 23 Dec");
    expect(to("US $1,299.98")).toBe("A$1,949.97");
    expect(to("€10")).toBe("A$16.50");
    expect(to("10 €")).toBe("A$16.50");
    expect(to("£8.50 each")).toBe("A$16.50");
    expect(to("GBP 85")).toBe("A$165.00");
    expect(to("20 dollars")).toBe("A$30.00");
    expect(to("¥1700")).toBe("A$16.50");
    expect(to("$1.1 million")).toBe("A$1.65M");
    expect(to("$20k")).toBe("A$30,000");
    expect(to("$40–60")).toBe("A$60.00 – A$90.00");
    expect(to("$40 - $60")).toBe("A$60.00 – A$90.00");
    expect(to("€10", us)).toBe("$11.00");
    expect(convert("€10", us, com)?.note).toBe("Rate of Dec 23");
  });
  it("knows which dollar by the site", () => {
    const at = (host: string, lang = "en") => ({ host, lang });
    expect(to("$40", au, at("shop.com.au"))).toBeUndefined();
    expect(to("$40", au, at("shop.example.com", "en-AU"))).toBeUndefined();
    expect(from("$15", au, at("shop.ca"))).toBe("CA$15.00");
    expect(from("NZ$18", us, com)).toBe("NZ$18.00");
    expect(to("110 kr", au, at("butik.se"))).toBe("A$16.50");
    expect(to("110 kr", au, com)).toBeUndefined();
    expect(from("¥79", au, at("shop.cn"))).toBe("CN¥79.00");
  });
  it("says nothing it does not know", () => {
    expect(to("A$40")).toBeUndefined();
    expect(to("$40", { ...au, rates: null })).toBeUndefined();
    expect(to("MXN 200")).toBeUndefined();
    expect(to("$1 $2 $3 $4")).toBeUndefined();
  });
});

describe("units", () => {
  it("are told in the system of the place", () => {
    for (const [s, t] of [
      ["10 miles", "16.1 km"], ["5 lb", "2.27 kg"], ["8 oz", "227 g"], ["12 fl oz", "355 ml"], ["70 mph", "113 km/h"], ["350°F", "177 °C"], ["350F", "177 °C"], ["72 degrees Fahrenheit", "22 °C"], ["1,200 sq ft", "111 m²"],
      ["27 inches", "68.6 cm"], ["10 x 12 in", "25.4 × 30.5 cm"], ["5'11\"", "1.80 m"], ["5 ft 11 in", "1.80 m"], ["6 ft", "1.83 m"], ["2 cups", "473 ml"], ["1 gallon", "3.79 L"], ["6 lb 4 oz", "2.83 kg"], ["30 mpg", "7.84 L/100 km"], ["a 6-inch pan", "15.2 cm"], ["-40°F", "-40 °C"],
    ] as const) expect(to(s), s).toBe(t);
    for (const [s, t] of [["100 km", "62.1 miles"], ["180 cm", "5 ft 11 in"], ["20°C", "68 °F"], ["500 g", "1.1 lb"], ["75 kg", "165 lb"], ["250 ml", "8.5 fl oz"], ["100 km/h", "62.1 mph"], ["50 m²", "538 sq ft"], ["5 litres", "1.32 gal"], ["1.8 m", "5 ft 11 in"]] as const) expect(to(s, us), s).toBe(t);
  });
  it("leaves alone what is theirs already, and what is no unit", () => {
    for (const s of ["10 km", "20°C", "500 g", "5 in the morning", "chapter 5 C", "Room 12", "2026", "v1.2.3", "10 minutes", "7 cupboards", "3 m away from it all"]) expect(to(s), s).toBeUndefined();
    expect(to("10 miles", us)).toBeUndefined();
    expect(to("10 miles", { ...au, country: "GB" })).toBeUndefined();
    expect(to("5 lb", { ...au, country: "GB" })).toBe("2.27 kg");
    expect(to("1 pint", au, { host: "pub.co.uk", lang: "en-GB" })).toBe("568 ml");
  });
});

describe("times", () => {
  it("are told by the clock here", () => {
    expect(to("3pm EST")).toBe("6:00 am, the next day");
    expect(from("3pm EST")).toBe("3 pm EST");
    expect(to("10:30 am PT")).toBe("4:30 am, the next day");
    expect(to("14:00 UTC")).toBe("12:00 am, the next day");
    expect(to("9 am GMT+2")).toBe("5:00 pm");
    expect(to("09:00 UTC+05:30")).toBe("1:30 pm");
    expect(to("9:00 UTC-3")).toBe("10:00 pm");
    expect(to("noon ET")).toBe("3:00 am, the next day");
    expect(to("10–11am PT")).toBe("4:00 am – 5:00 am, the next day");
    expect(to("8pm Eastern")).toBe("11:00 am, the next day");
    expect(to("9 am AEST", us)).toBe("6:00 pm, the day before");
  });
  it("go by the date in the text", () => {
    // New York is an hour nearer in July.
    expect(to("July 8, 3pm ET")).toBe("5:00 am, Thu 9 July");
    expect(to("8 January 2027, 3pm ET")).toBe("6:00 am, Sat 9 Jan");
  });
  it("leaves alone what is no time, or the same time", () => {
    for (const s of ["9 am AEST", "3pm", "est. 1990", "5 pt", "25:00 UTC", "13pm EST", "3 est", "the 12 west"]) expect(to(s), s).toBeUndefined();
  });
  it("knows how far a clock is from UTC", () => {
    expect(offsetAt("Australia/Brisbane", au.now)).toBe(600);
    expect(offsetAt("America/New_York", new Date("2026-07-08T12:00:00Z"))).toBe(-240);
    expect(offsetAt("Asia/Kolkata", au.now)).toBe(330);
  });
});

describe("the rest", () => {
  it("does nothing with reading", () => {
    expect(to("It cost $40 when we bought it on the way home from the shops, which is more than I would have thought.")).toBeUndefined();
    expect(to("")).toBeUndefined();
  });
  it("knows a country by its time zone", () => {
    for (const [z, c] of [["Australia/Perth", "AU"], ["America/Toronto", "CA"], ["America/New_York", "US"], ["Europe/London", "GB"], ["Europe/Vilnius", "DE"], ["Etc/UTC", "US"]] as const) expect(countryOf(z)).toBe(c);
  });
  it("knows another language when it sees one", () => {
    for (const [t, l] of [["Guten Tag", "de"], ["こんにちは", ""], ["Привет, мир", "en"], ["你好", ""]] as const) expect(foreign(t, l, "en-US"), t).toBe(true);
    for (const [t, l] of [["Good day", "en-AU"], ["Good day", ""], ["Good day", "ja"], ["$40", "de"], ["12", "ja"]] as const) expect(foreign(t, l, "en"), t).toBe(false);
    expect(foreign("Good day", "", "ja")).toBe(true);
    expect(foreign("日本語", "", "ja")).toBe(false);
  });
});
