// A stand-in for somebody's Home Assistant, for driving Promptly's real
// connector end to end: its websocket and the few HTTP answers Promptly asks
// for, in Home Assistant's own shapes (registries, states, state_changed
// events, action responses). The same house and the same manners as
// backend/tests/fake_home_assistant.py: the token's user isn't an
// administrator, and what needs one is refused.
//
// It listens on this computer only; the stack's backend reaches it as
// host.docker.internal.
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export const TOKEN = `eyJhbGciOiJIUzI1NiJ9.${"e2e".repeat(30)}.good`;

type Row = Record<string, unknown>;
export type State = { entity_id: string; state: string; attributes: Row; last_changed: string; last_reported: string; last_updated: string; context: Row };
type Msg = { id: number; type: string; event_type?: string; domain?: string; service?: string; service_data?: Row; target?: { entity_id?: string | string[] }; access_token?: string };

const ctx = { id: "01J", parent_id: null, user_id: null };
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString().replace("Z", "+00:00");
/** How a device is. ``ago``: seconds since it last changed. */
export function state(entity_id: string, value: string, name = "", attributes: Row = {}, ago = 7200): State {
  return { entity_id, state: value, attributes: { ...(name ? { friendly_name: name } : {}), ...attributes }, last_changed: iso(ago), last_reported: iso(ago), last_updated: iso(ago), context: ctx };
}
/** A line of the entity registry. */
export const entry = (entity_id: string, device: string | null = null, platform = "demo", more: Row = {}): Row & { entity_id: string } => ({
  entity_id, device_id: device, platform, config_entry_id: `entry_${platform}`, area_id: null, disabled_by: null, hidden_by: null, entity_category: null,
  name: null, original_name: null, icon: null, has_entity_name: true, labels: [], categories: {}, options: {}, unique_id: `${platform}-${entity_id}`, id: entity_id.replace(".", ""), ...more,
});
export const device = (id: string, area: string | null = null, more: Row = {}): Row => ({
  id, area_id: area, name: id, name_by_user: null, manufacturer: null, model: null, identifiers: [["demo", id]], connections: [], disabled_by: null, entry_type: null, via_device_id: null, config_entries: [], ...more,
});
export const area = (area_id: string, name: string, more: Row = {}): Row => ({
  area_id, name, aliases: [], floor_id: null, icon: null, labels: [], picture: null, temperature_entity_id: null, humidity_entity_id: null, ...more,
});

const LAMP: Row = { supported_color_modes: ["color_temp", "xy"], color_mode: "color_temp", color_temp_kelvin: 2700, min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500, supported_features: 44 };
/** ``bri`` in percent. */
export const lamp = (id: string, name: string, on: boolean, bri = 50) => state(id, on ? "on" : "off", name, on ? { brightness: Math.round((bri * 255) / 100), ...LAMP } : { ...LAMP, brightness: null, color_mode: null });
const degrees = { device_class: "temperature", unit_of_measurement: "°C", state_class: "measurement" };
export const thermometer = (id: string, name: string, value: string) => state(id, value, name, degrees);
// What a speaker can do, as Home Assistant adds it up: pause 1, seek 2, volume 4, mute 8, previous 16, next 32, play 16384.
export const speaker = (id: string, name: string, value: string, more: Row = {}) => state(id, value, name, { device_class: "speaker", volume_level: 0.3, supported_features: 1 | 4 | 8 | 16 | 32 | 16384, ...more });

/** Only an administrator may ask these: Promptly shouldn't, and isn't. */
const ADMIN_ONLY = /^(config\/(area|device|entity)_registry\/(create|update|delete|remove)|config_entries\/(flow|subscribe)|config\/auth|supervisor|system_log)/;
/** All that connecting, staying connected and leaving may send. */
export const READS = ["get_states", "config/area_registry/list", "config/device_registry/list", "config/entity_registry/list", "subscribe_events", "ping"];

class Line {
  private buffered = Buffer.alloc(0);
  private parts: Buffer[] = [];
  open = true;
  subs: { id: number; kind: string }[] = [];
  constructor(private socket: Duplex, private onText: (line: Line, text: string) => void, onClose: (line: Line) => void) {
    socket.on("data", (d: Buffer) => this.read(d));
    const over = () => {
      if (!this.open) return;
      this.open = false;
      onClose(this);
    };
    socket.on("close", over);
    socket.on("error", over);
  }
  private frame(op: number, body: Buffer) {
    if (!this.open) return;
    const n = body.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127, 0, 0, 0, 0]), Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])]);
    this.socket.write(Buffer.concat([head, body]));
  }
  send(msg: unknown) {
    this.frame(1, Buffer.from(JSON.stringify(msg)));
  }
  close() {
    this.frame(8, Buffer.from([3, 232]));
    this.socket.end();
  }
  drop() {
    this.socket.destroy();
  }
  private read(d: Buffer) {
    this.buffered = Buffer.concat([this.buffered, d]);
    for (;;) {
      const b = this.buffered;
      if (b.length < 2) return;
      let n = b[1] & 127;
      let at = 2;
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); at = 10; }
      const masked = (b[1] & 128) !== 0;
      const from = at + (masked ? 4 : 0);
      if (b.length < from + n) return;
      const body = Buffer.from(b.subarray(from, from + n));
      if (masked) for (let i = 0; i < n; i++) body[i] ^= b[at + (i % 4)];
      this.buffered = b.subarray(from + n);
      const op = b[0] & 15;
      if (op === 8) { this.close(); return; }
      if (op === 9) { this.frame(10, body); continue; }
      if (op === 10) continue;
      this.parts.push(body);
      if (b[0] & 128) {
        const text = Buffer.concat(this.parts).toString("utf8");
        this.parts = [];
        this.onText(this, text);
      }
    }
  }
}

export class FakeHA {
  areas: Row[] = [];
  devices: Row[] = [];
  registry: (Row & { entity_id: string })[] = [];
  states = new Map<string, State>();
  /** What it lets in. Another one here is a token that was deleted. */
  token = TOKEN;
  /** Every websocket message after signing in, and every HTTP request. */
  readonly got: Omit<Msg, "id">[] = [];
  readonly http: string[] = [];
  readonly refused: string[] = [];
  /** What music_assistant.search finds, by words; what was played last. */
  finds: Record<string, Row> = {};
  recent: Row[] = [];
  private lines = new Set<Line>();
  private server: http.Server | null = null;
  port = 0;

  constructor(house: { areas?: Row[]; devices?: Row[]; registry?: (Row & { entity_id: string })[]; states?: State[] } = {}) {
    this.areas = house.areas ?? [];
    this.devices = house.devices ?? [];
    this.registry = house.registry ?? [];
    for (const s of house.states ?? []) this.states.set(s.entity_id, s);
  }

  /** Where Promptly finds it. */
  async up(): Promise<string> {
    const server = http.createServer((req, res) => {
      this.http.push(`${req.method} ${(req.url ?? "").split("?")[0]}`);
      if (req.headers.authorization !== `Bearer ${this.token}`) return void res.writeHead(401).end();
      return void res.writeHead(404).end();
    });
    server.on("upgrade", (req, socket) => {
      const key = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
      let known = false;
      const line = new Line(
        socket,
        (l, text) => {
          const msg = JSON.parse(text) as Msg;
          if (known) return this.answer(l, msg);
          if (msg.type !== "auth" || msg.access_token !== this.token) {
            l.send({ type: "auth_invalid", message: "Invalid access token or password" });
            return l.close();
          }
          known = true;
          this.lines.add(l);
          l.send({ type: "auth_ok", ha_version: "2026.12.4" });
        },
        (l) => this.lines.delete(l),
      );
      line.send({ type: "auth_required", ha_version: "2026.12.4" });
    });
    await new Promise<void>((ok, no) => server.once("error", no).listen(this.port, "127.0.0.1", () => ok()));
    this.server = server;
    this.port = (server.address() as AddressInfo).port;
    return `http://host.docker.internal:${this.port}`;
  }

  /** It stops: a restart, a power cut. ``up()`` again brings it back at the same address. */
  async down() {
    const server = this.server;
    this.server = null;
    for (const l of [...this.lines]) l.drop();
    this.lines.clear();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }

  /** Somebody deletes the token in Home Assistant: it lets go of whoever used it. */
  revoke() {
    this.token = "gone";
    for (const l of [...this.lines]) l.close();
  }

  get connected() {
    return this.lines.size > 0;
  }

  // ---- what happens in the house

  /** Somebody uses the switch on the wall. */
  set(entity_id: string, value: string, attributes: Row = {}) {
    const old = this.states.get(entity_id) ?? null;
    const now = state(entity_id, value, "", { ...(old?.attributes ?? {}), ...attributes }, 0);
    this.states.set(entity_id, now);
    this.tell("state_changed", { entity_id, old_state: old, new_state: now });
  }
  /** Something is added (or changed) in Home Assistant itself. */
  add(what: { area?: Row; device?: Row; entry?: Row & { entity_id: string }; state?: State }) {
    if (what.area) { this.areas.push(what.area); this.tell("area_registry_updated", { action: "create", area_id: what.area.area_id }); }
    if (what.device) { this.devices.push(what.device); this.tell("device_registry_updated", { action: "create", device_id: what.device.id }); }
    if (what.entry) { this.registry.push(what.entry); this.tell("entity_registry_updated", { action: "create", entity_id: what.entry.entity_id }); }
    if (what.state) { this.states.set(what.state.entity_id, what.state); this.tell("state_changed", { entity_id: what.state.entity_id, old_state: null, new_state: what.state }); }
  }
  remove(entity_id: string) {
    const old = this.states.get(entity_id) ?? null;
    this.states.delete(entity_id);
    this.registry = this.registry.filter((e) => e.entity_id !== entity_id);
    this.tell("entity_registry_updated", { action: "remove", entity_id });
    this.tell("state_changed", { entity_id, old_state: old, new_state: null });
  }
  private tell(kind: string, data: Row) {
    for (const l of this.lines) for (const s of l.subs) if (s.kind === kind) l.send({ id: s.id, type: "event", event: { event_type: kind, data, origin: "LOCAL", time_fired: iso(), context: ctx } });
  }

  // ---- what it was asked to do

  /** "light.turn_off light.lamp", in order. (Home Assistant's own
   *  homeassistant.turn_off, which does it for any kind of device, reads as
   *  the device's.) */
  get did(): string[] {
    return this.got
      .filter((m) => m.type === "call_service")
      .map((m) => {
        const ids = [m.target?.entity_id ?? []].flat() as string[];
        return [`${m.domain === "homeassistant" ? ids[0].split(".")[0] : m.domain}.${m.service}`, ...ids].join(" ");
      });
  }
  /** The actions on one device. */
  on(entity_id: string): string[] {
    return this.did.filter((d) => d.split(" ").slice(1).includes(entity_id)).map((d) => d.split(" ")[0].split(".")[1]);
  }
  calls(service: string) {
    return this.got.filter((m) => m.type === "call_service" && `${m.domain}.${m.service}` === service);
  }

  private answer(line: Line, msg: Msg) {
    const { id, ...rest } = msg;
    this.got.push(rest);
    const ok = (result: unknown = null) => line.send({ id, type: "result", success: true, result });
    const no = (code: string, message: string) => line.send({ id, type: "result", success: false, error: { code, message } });
    if (ADMIN_ONLY.test(msg.type)) {
      this.refused.push(msg.type);
      return no("unauthorized", "Unauthorized");
    }
    switch (msg.type) {
      case "ping": return line.send({ id, type: "pong" });
      case "get_states": return ok([...this.states.values()]);
      case "config/area_registry/list": return ok(this.areas);
      case "config/device_registry/list": return ok(this.devices);
      case "config/entity_registry/list": return ok(this.registry);
      case "subscribe_events": line.subs.push({ id, kind: String(msg.event_type) }); return ok();
      case "call_service": return this.service(msg, ok, no);
      default: return no("unknown_command", "Unknown command.");
    }
  }

  private service(msg: Msg, ok: (r?: unknown) => void, no: (code: string, m: string) => void) {
    const [domain, service, data] = [msg.domain!, msg.service!, msg.service_data ?? {}];
    const ids = [msg.target?.entity_id ?? []].flat() as string[];
    const done = (response: unknown = null) => ok({ context: ctx, response });
    if (domain === "music_assistant") {
      if (!this.registry.some((e) => e.platform === "music_assistant")) return no("service_validation_error", `Action ${domain}.${service} not found`);
      const none = { artists: [], albums: [], tracks: [], playlists: [], radio: [] };
      if (service === "search") return done({ ...none, ...(this.finds[String(data.name).toLowerCase()] ?? {}) });
      if (service === "get_library") return done({ items: data.media_type === "track" ? this.recent : [], limit: 1, offset: 0, order_by: data.order_by, media_type: data.media_type });
      for (const i of ids) this.set(i, "playing", { media_title: String(data.media_id) });
      return done();
    }
    if (domain === "scene") return done();
    for (const i of ids) {
      const s = this.states.get(i);
      if (!s) continue;
      // A group passes it on to what's in it, and says how they are together.
      const inside = i.startsWith("scene.") ? [] : ((s.attributes.entity_id as string[] | undefined) ?? []);
      for (const one of [...inside, i]) {
        const bri = typeof data.brightness_pct === "number" ? { brightness: Math.round((data.brightness_pct * 255) / 100) } : {};
        if (service === "turn_on") this.set(one, "on", { ...(typeof this.states.get(one)?.attributes.brightness === "number" || !one.startsWith("light.") ? {} : { brightness: 255 }), ...bri });
        else if (service === "turn_off") this.set(one, "off", one.startsWith("light.") ? { brightness: null } : {});
        else if (service === "toggle") this.set(one, this.states.get(one)?.state === "on" ? "off" : "on");
        else if (service === "lock" || service === "unlock") this.set(one, `${service}ed`);
        else if (service === "open_cover") this.set(one, "open");
        else if (service === "close_cover") this.set(one, "closed");
        else if (service === "media_pause") this.set(one, "paused");
        else if (service === "media_play") this.set(one, "playing");
      }
    }
    done();
  }
}

/** The house from the backend's tests: downlights hidden in a group, a fridge
 *  that says how cold it is, a room sensor the area names, a Hue room, a WiiM
 *  speaker that Music Assistant and Cast know too, and a front door. */
export function aHouse(): FakeHA {
  const hidden = { hidden_by: "integration" };
  const quiet = { entity_category: "diagnostic" };
  const uuid = "FF31F09E-5C5A-4D8A-A1B2-AAAA00001111";
  return new FakeHA({
    areas: [area("kitchen", "Kitchen", { temperature_entity_id: "sensor.kitchen_climate_temperature" }), area("lounge", "Lounge"), area("hall", "Hall"), area("study", "Study")],
    devices: [
      device("d_down1", "kitchen"), device("d_down2", "kitchen"), device("d_fridge", "kitchen"), device("d_air", "kitchen"),
      device("d_lamp", "lounge"), device("d_shelf", "lounge"), device("d_hue_room", "lounge", { entry_type: "service" }), device("d_lock", "hall"),
      device("d_wiim", "lounge", { model: "WiiM Pro", identifiers: [["wiim", `uuid:${uuid}`], ["music_assistant", "up_ff31f09e"]] }),
      device("d_cast", "lounge", { model: "WiiM Pro", identifiers: [["cast", uuid.replace(/-/g, "")]] }),
      device("d_s1", "study"), device("d_s2", "study"),
    ],
    registry: [
      entry("light.down_1", "d_down1", "hue", hidden), entry("light.down_2", "d_down2", "hue", hidden), entry("light.kitchen_downlights", null, "group", { area_id: "kitchen" }),
      entry("sensor.fridge_temperature", "d_fridge", "smartthings"), entry("sensor.kitchen_climate_temperature", "d_air", "aqara"),
      entry("sensor.kitchen_climate_signal", "d_air", "aqara", quiet), entry("sensor.kitchen_climate_battery", "d_air", "aqara", quiet),
      entry("light.lamp", "d_lamp", "hue"), entry("light.shelf", "d_shelf", "hue"), entry("light.lounge", "d_hue_room", "hue"),
      entry("lock.front", "d_lock", "yale"), entry("sensor.front_battery", "d_lock", "yale", quiet), entry("button.front_ping", "d_lock", "yale", { entity_category: "config" }),
      entry("media_player.lounge", "d_wiim", "wiim", { unique_id: `uuid:${uuid}` }), entry("media_player.lounge_2", "d_wiim", "music_assistant"),
      entry("media_player.lounge_cast", "d_cast", "cast", { unique_id: uuid.toLowerCase() }),
      entry("sensor.study_a", "d_s1", "aqara"), entry("sensor.study_b", "d_s2", "aqara"), entry("person.sam", null, "person"),
    ],
    states: [
      lamp("light.down_1", "Downlight 1", true, 80), lamp("light.down_2", "Downlight 2", true, 80),
      state("light.kitchen_downlights", "on", "Kitchen downlights", { ...LAMP, brightness: 204, entity_id: ["light.down_1", "light.down_2"] }),
      thermometer("sensor.fridge_temperature", "Fridge temperature", "4.1"), thermometer("sensor.kitchen_climate_temperature", "Kitchen climate Temperature", "22.4"),
      state("sensor.kitchen_climate_signal", "-60", "Kitchen climate Signal", { device_class: "signal_strength", unit_of_measurement: "dBm" }),
      state("sensor.kitchen_climate_battery", "71", "Kitchen climate Battery", { device_class: "battery", unit_of_measurement: "%" }),
      lamp("light.lamp", "Floor lamp", true, 50), lamp("light.shelf", "Shelf", false),
      state("light.lounge", "on", "Lounge", { brightness: 128, is_hue_group: true, hue_type: "room", entity_id: ["light.lamp", "light.shelf"], lights: ["Floor lamp", "Shelf"] }),
      state("lock.front", "locked", "Front door"), state("sensor.front_battery", "9", "Front door Battery", { device_class: "battery", unit_of_measurement: "%" }),
      state("button.front_ping", "unknown", "Front door Ping"),
      speaker("media_player.lounge", "Lounge speaker", "idle"), speaker("media_player.lounge_2", "Lounge", "idle", { mass_player_type: "player" }),
      state("media_player.lounge_cast", "off", "Lounge", { supported_features: 1 | 4 | 16384 }),
      thermometer("sensor.study_a", "Desk sensor", "20.1"), thermometer("sensor.study_b", "Window sensor", "23.9"),
      state("person.sam", "home", "Sam"), state("sun.sun", "above_horizon", "Sun"),
    ],
  });
}
