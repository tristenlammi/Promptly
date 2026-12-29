/* Tiny in-module signals between tabs: "open this booking" when jumping
 * from the itinerary to Bookings. */

let focusBooking: string | null = null;
let focusDay: string | null = null;

export function requestBooking(id: string) {
  focusBooking = id;
}
export function takeBooking(): string | null {
  const v = focusBooking;
  focusBooking = null;
  return v;
}
export function requestDay(day: string) {
  focusDay = day;
}
export function takeDay(): string | null {
  const v = focusDay;
  focusDay = null;
  return v;
}
