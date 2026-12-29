import {
  AlarmClock, Apple, Bath, Bed, Bike, BookOpen, Brain, Briefcase, Brush, CalendarHeart, Carrot, CigaretteOff, Coffee, Dog, Droplets, Dumbbell, Flower, Footprints,
  GlassWater, GraduationCap, Guitar, HandHeart, Heart, HeartPulse, House, Languages, Leaf, Moon, Music, NotebookPen, Palette, Pencil, PersonStanding, Phone, PiggyBank,
  Pill, Salad, ShoppingBasket, ShowerHead, Smartphone, Smile, Sparkles, Sprout, Sun, Target, Timer, Trash, Tv, Users, Utensils, WashingMachine, Waves, Wind, WineOff,
  type LucideIcon,
} from "lucide-react";

/*
 * The line picture in a habit's circle. A habit keeps a name from PICTURES (the
 * server knows the same names: actions.ICONS). An older one has an emoji: it
 * becomes the picture that means the same, and stays itself where none does.
 */
export const PICTURES: Record<string, LucideIcon> = {
  "glass-water": GlassWater, "pill": Pill, "book-open": BookOpen, "notebook-pen": NotebookPen, "dumbbell": Dumbbell, "footprints": Footprints,
  "moon": Moon, "sun": Sun, "heart": Heart, "smile": Smile, "brain": Brain, "person-standing": PersonStanding,
  "salad": Salad, "apple": Apple, "carrot": Carrot, "utensils": Utensils, "coffee": Coffee, "droplets": Droplets,
  "brush": Brush, "shower-head": ShowerHead, "bath": Bath, "bed": Bed, "alarm-clock": AlarmClock, "timer": Timer,
  "bike": Bike, "waves": Waves, "wind": Wind, "heart-pulse": HeartPulse, "dog": Dog, "sprout": Sprout,
  "leaf": Leaf, "flower": Flower, "house": House, "washing-machine": WashingMachine, "trash": Trash, "shopping-basket": ShoppingBasket,
  "languages": Languages, "graduation-cap": GraduationCap, "pencil": Pencil, "palette": Palette, "music": Music, "guitar": Guitar,
  "phone": Phone, "users": Users, "hand-heart": HandHeart, "calendar-heart": CalendarHeart, "smartphone": Smartphone, "tv": Tv,
  "cigarette-off": CigaretteOff, "wine-off": WineOff, "briefcase": Briefcase, "piggy-bank": PiggyBank, "target": Target, "sparkles": Sparkles,
};

const FROM_EMOJI: Record<string, string> = {
  "💧": "glass-water", "🚰": "glass-water", "🥤": "glass-water", "🫗": "glass-water", "🏃": "footprints", "🚶": "footprints", "👟": "footprints", "🥾": "footprints",
  "🧘": "person-standing", "📚": "book-open", "📖": "book-open", "📕": "book-open", "✍": "notebook-pen", "📝": "notebook-pen", "📓": "notebook-pen", "📔": "notebook-pen",
  "🥗": "salad", "🥦": "salad", "🥬": "salad", "🥕": "carrot", "🍎": "apple", "🍏": "apple", "🍌": "apple", "🍓": "apple", "🍽": "utensils", "🍳": "utensils",
  "💪": "dumbbell", "🏋": "dumbbell", "🛏": "bed", "😴": "moon", "🌙": "moon", "💤": "moon", "🦷": "brush", "🪥": "brush", "🧹": "brush", "🧽": "brush", "🧠": "brain",
  "🎯": "target", "🗣": "languages", "🎸": "guitar", "🎹": "music", "🎵": "music", "🎶": "music", "🎤": "music", "🎻": "music", "🎨": "palette", "🌱": "sprout", "🪴": "sprout",
  "🌿": "leaf", "🌸": "flower", "🌻": "flower", "☀": "sun", "🌞": "sun", "🌅": "sun", "🙏": "hand-heart", "🤲": "hand-heart", "💊": "pill", "📵": "smartphone", "📱": "smartphone",
  "🚭": "cigarette-off", "🍷": "wine-off", "🍺": "wine-off", "🍸": "wine-off", "☕": "coffee", "🍵": "coffee", "💰": "piggy-bank", "💵": "piggy-bank", "🐷": "piggy-bank",
  "📞": "phone", "☎": "phone", "❤": "heart", "💕": "heart", "🫀": "heart-pulse", "🐕": "dog", "🐶": "dog", "🦮": "dog", "🚴": "bike", "🚲": "bike", "🏊": "waves", "🌊": "waves",
  "🧴": "droplets", "🚿": "shower-head", "🛁": "bath", "⏰": "alarm-clock", "⏱": "timer", "🏠": "house", "🧺": "washing-machine", "🗑": "trash", "🛒": "shopping-basket",
  "💻": "briefcase", "💼": "briefcase", "🎓": "graduation-cap", "✏": "pencil", "🖊": "pencil", "👪": "users", "👨‍👩‍👧": "users", "📺": "tv", "😊": "smile", "🙂": "smile", "✨": "sparkles", "🌬": "wind",
};

/** Skin tones, "man"/"woman" and the picture sign say nothing about the habit. */
const plain = (emoji: string) => emoji.replace(/[\u{1F3FB}-\u{1F3FF}]|\uFE0F|\u200D(?:\u2640|\u2642)/gu, "");

// The first that fits wins, so what is said more exactly stands first.
const FROM_WORDS: [RegExp, string][] = [
  [/\b(vitamins?|tablets?|pills?|medicine|medication|supplements?|creatine)\b/, "pill"],
  [/\b(plants?|garden(ing)?|weed(ing)?)\b/, "sprout"],
  [/\b(water|hydrate)\b/, "glass-water"],
  [/\b(dog|puppy)\b/, "dog"],
  [/\b(gym|work ?outs?|weights|lift(ing)?|push-?ups?|sit-?ups?|squats?|exercise|training|strength)\b/, "dumbbell"],
  [/\b(cycl(e|ing)|bike|ride)\b/, "bike"],
  [/\b(swim(ming)?|pool)\b/, "waves"],
  [/\b(walks?|walking|run(ning)?|jog(ging)?|steps?|hike|hiking)\b/, "footprints"],
  [/\b(stretch(ing|es)?|yoga|pilates|posture)\b/, "person-standing"],
  [/\b(breath(e|ing)?|meditat(e|ion|ing)|mindful(ness)?|calm)\b/, "wind"],
  [/\b(journal(ling|ing)?|diary|gratitude|write|writing)\b/, "notebook-pen"],
  [/\b(phone|screens?|scroll(ing)?|social media|instagram|tiktok)\b(?!.*\b(mum|dad|nan|gran|friend|family)\b)/, "smartphone"],
  [/\b(ring|call|text|message)\b|\b(mum|mom|dad|gran(ny)?|nana?|grandad)\b/, "phone"],
  [/\b(read(ing)?|books?|pages?|chapters?)\b/, "book-open"],
  [/\b(spanish|french|german|italian|japanese|korean|chinese|mandarin|portuguese|dutch|arabic|hindi|welsh|language|duolingo|vocab(ulary)?)\b/, "languages"],
  [/\b(study|studying|homework|revise|revision|lesson|learn(ing)?|maths?|course)\b/, "graduation-cap"],
  [/\b(guitar|ukulele|bass)\b/, "guitar"],
  [/\b(piano|violin|sing(ing)?|drums?|instrument|music|practi[sc]e)\b/, "music"],
  [/\b(draw(ing)?|paint(ing)?|sketch(ing)?|art|knit(ting)?|craft)\b/, "palette"],
  [/\b(teeth|tooth|floss(ing)?|brush)\b/, "brush"],
  [/\b(shower)\b/, "shower-head"],
  [/\b(bath)\b/, "bath"],
  [/\b(skin ?care|moisturi[sz]er?|sunscreen|sun cream|face wash)\b/, "droplets"],
  [/\b(make (my|the) bed)\b/, "bed"],
  [/\b(wake|get up|alarm)\b/, "alarm-clock"],
  [/\b(sleep|bed(time)?|lights? out|nap)\b/, "moon"],
  [/\b(vegetables?|veg(gies)?|salad|greens)\b/, "salad"],
  [/\b(fruit|snacks?|sugar|sweets|chocolate|soda|soft drinks?)\b/, "apple"],
  [/\b(protein|eat(ing)?|cook(ing)?|breakfast|lunch|dinner|meals?|calories|take ?away)\b/, "utensils"],
  [/\b(coffee|caffeine|tea)\b/, "coffee"],
  [/\b(smok(e|ing)|cigarettes?|vap(e|ing))\b/, "cigarette-off"],
  [/\b(alcohol|wine|beer|drinking|booze)\b/, "wine-off"],
  [/\b(laundry|washing)\b/, "washing-machine"],
  [/\b(bins?|rubbish|trash)\b/, "trash"],
  [/\b(tidy|clean(ing)?|dishes|hoover|vacuum|sweep|declutter|kitchen|house)\b/, "house"],
  [/\b(shopping|groceries)\b/, "shopping-basket"],
  [/\b(save|saving|money|budget|spend(ing)?)\b/, "piggy-bank"],
  [/\b(tv|telly|netflix)\b/, "tv"],
  [/\b(pray(er)?|church|kind(ness)?|volunteer)\b/, "hand-heart"],
  [/\b(family|kids|children|friends?)\b/, "users"],
  [/\b(date night|partner|wife|husband)\b/, "calendar-heart"],
  [/\b(work|inbox|email|code|coding|desk)\b/, "briefcase"],
  [/\b(outside|fresh air|nature)\b/, "leaf"],
  [/\b(sunlight|morning light)\b/, "sun"],
  [/\b(blood pressure|heart|cardio|physio)\b/, "heart-pulse"],
  [/\b(smile|laugh|thank)\b/, "smile"],
];

export function guessPicture(name: string): string {
  const s = name.toLowerCase();
  return FROM_WORDS.find(([re]) => re.test(s))?.[1] ?? "";
}

export interface Pictured {
  name: string;
  icon?: string;
  emoji?: string;
}

/** The picture's name, or "" when the habit's own emoji (or a plain mark) is drawn. */
export function pictureOf(h: Pictured): string {
  if (h.icon && PICTURES[h.icon]) return h.icon;
  if (h.emoji) return FROM_EMOJI[plain(h.emoji)] ?? "";
  return guessPicture(h.name) || "sparkles";
}

export function Picture({ of: h }: { of: Pictured }) {
  const Icon = PICTURES[pictureOf(h)];
  return Icon ? <Icon strokeWidth={1.75} aria-hidden /> : <span aria-hidden className="hc-emoji">{h.emoji}</span>;
}
