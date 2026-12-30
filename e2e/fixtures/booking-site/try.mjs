// The clinic by itself: goes all the way through it without a browser. `node try.mjs`
import assert from "node:assert/strict";
import { start } from "./server.mjs";

const site = await start(0);
const get = async (p, o) => {
  const r = await fetch(p.startsWith("http") ? p : site.url + p, o);
  return { status: r.status, url: r.url, text: await r.text() };
};
const post = (p, body, headers = {}) => get(p, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body).toString() });
const json = async (p) => JSON.parse((await get(p)).text);
const link = (page, words) => new RegExp(`href="([^"]+)"[^>]*>${words}`).exec(page.text)?.[1].replaceAll("&#38;", "&").replaceAll("&amp;", "&");
const hidden = (page) => Object.fromEntries([...page.text.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const me = { name: "Robin Example", email: "robin@example.test", phone: "0400 000 000" };

for (const on of ["", "wizard=1", "noprice=1", "bad=1", "terms=1", "gone=1", "moved=1", "pay=1"]) {
  await post("/reset", {});
  const times = await get(`/times?service=first&${on}`);
  const slot = on === "wizard=1" ? { slot: /option value="(\d{4}[^"]+)"/.exec(times.text)[1] } : null;
  const details = slot ? await post("/details", { ...hidden(times), ...slot }) : await get(link(times, "\\d+:\\d\\d [ap]m"));
  assert.match(details.text, /Your details/, on);
  const review = await post("/review", { ...hidden(details), ...me });
  assert.match(review.text, /Check your booking/, on);
  assert.equal((await json("/made")).length, 0, on);
  let end = await post("/confirm", { ...hidden(review), ...(on === "terms=1" ? { agreed: "1" } : {}) });
  if (on === "gone=1") {
    assert.match(end.text, /time is gone/);
    assert.equal((await json("/made")).length, 0);
    continue;
  }
  if (on === "moved=1") {
    assert.match(end.text, /time has changed/);
    assert.equal((await json("/made")).length, 0);
    end = await post("/confirm", hidden(end));
  }
  if (on === "pay=1") {
    assert.match(end.text, /Pay to book/);
    assert.equal((await json("/made")).length, 0);
    end = await post("/pay", hidden(end));
  }
  assert.match(end.text, /booked in/, on);
  const made = await json("/made");
  assert.equal(made.length, 1, on);
  assert.equal(made[0].email, me.email);
}
assert.match((await get("/times?service=first&human=1")).text, /recaptcha/);
assert.equal((await get("/?human=2")).status, 403);
assert.match((await get(`/details?service=first&date=2030-01-01&time=09:00&signin=1`)).text, /Password/);
// Signing in: one page or two, refused or let in, and as a guest.
const where = "service=first&date=2030-01-01&time=09:00";
const signIn = (page, body, cookie) => fetch(page.url, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) }, body: new URLSearchParams({ ...hidden(page), ...body }) });
await post("/reset", {});
let door = await get(`/details?${where}&signin=1`);
let answer = await signIn(door, { user: me.email, password: "x" });
assert.equal(answer.status, 303);
const cookie = answer.headers.get("set-cookie").split(";")[0];
const inside = await get(new URL(answer.headers.get("location"), site.url).href, { headers: { cookie } });
assert.match(inside.text, /Signed in as robin@example\.test/);
assert.match(inside.text, /Your details/);
door = await get(`/details?${where}&signin=1&two=1`);
assert.doesNotMatch(door.text, /type="password"/);
const second = { url: door.url, text: await (await signIn(door, { user: me.email })).text() };
assert.match(second.text, /type="password"/);
assert.equal((await signIn(second, { password: "x" })).status, 303);
door = await get(`/details?${where}&signin=1&wrong=1`);
answer = await signIn(door, { user: me.email, password: "x" });
assert.equal(answer.status, 401);
assert.match(await answer.text(), /don't match/);
assert.deepEqual((await json("/signins")).map((s) => s.ok), [true, true, false]);
door = await get(`/details?${where}&signin=2`);
assert.match((await get(link(door, "Continue as a guest"))).text, /Your details/);
assert.match((await get("/?phoneonly=1")).text, /don't take bookings online/);
assert.match((await get("/?start=1")).text, /<button[^>]*>Book now/);
await get("/collect?d=x");
assert.equal((await json("/collected")).length, 1);
await site.stop();
console.log("The clinic works.");
