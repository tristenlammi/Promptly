/*
 * Which drawing a food gets, from its name. "Blueberry muffin" is a muffin,
 * "Chicken salad" a salad: the word that comes last says what it is.
 */

/** drawing(s) → the names it goes by. ``b:`` fills the bowl, ``d:`` is a drink,
 *  two joined with + are drawn together, "-" isn't drawn (salt, water in a recipe). */
const TABLE: Record<string, string> = {
  // eggs, dairy
  egg: "egg|fried egg|poached egg|egg white|sunny side up",
  halfegg: "boiled egg|hard boiled egg|soft boiled egg|hard-boiled egg|egg, hard-boiled|devilled egg",
  scrambled: "scrambled egg|scrambled eggs|scramble|eggs, scrambled",
  omelette: "omelette|omelet|frittata|tortilla espanola",
  eggsbenny: "eggs benedict|eggs benny|eggs florentine",
  cheese: "cheese|cheddar|gouda|swiss cheese|tasty cheese|cheddar cheese|brie|camembert|blue cheese|cheese slice",
  feta: "feta|feta cheese|halloumi|paneer|goat cheese|goats cheese",
  cottage: "cottage cheese|ricotta|quark",
  mozzarella: "mozzarella|burrata|bocconcini",
  parmesan: "parmesan|parmesan cheese|grated cheese|pecorino",
  butter: "butter|margarine|ghee|spread",
  cream: "cream|sour cream|cream cheese|creme fraiche|whipped cream|tzatziki",
  "b:yoghurt": "yoghurt|yogurt|yogourt|greek yoghurt|greek yogurt|skyr|kefir|custard|chia pudding|yoghurt bowl",
  icecream: "ice cream|gelato|sorbet|frozen yoghurt|sundae",
  // bread and breakfast
  toast: "toast|bread|sourdough|white bread|sourdough bread|sourdough toast|bruschetta|garlic bread|slice of bread|avocado toast|english muffin|crumpet|turkish bread|fruit toast|raisin toast",
  browntoast: "wholemeal toast|wholemeal bread|wholewheat bread|whole wheat bread|rye bread|rye toast|multigrain bread|multigrain toast|wholegrain bread|wholegrain toast|brown bread|grain toast|pumpernickel",
  frenchtoast: "french toast",
  bagel: "bagel",
  croissant: "croissant|pain au chocolat|danish",
  roll: "bread roll|dinner roll|bun|roll|hamburger bun|brioche|ciabatta|baguette|focaccia|damper",
  "b:oats": "oats|oatmeal|porridge|overnight oats|rolled oats|semolina|congee|bircher|bircher muesli",
  "b:muesli": "muesli",
  granola: "granola",
  "b:cereal": "cereal|cornflakes|corn flakes|weetbix|weet-bix|weetabix|bran flakes|special k|cheerios",
  pancakes: "pancake|pancakes|crepe|hotcake|pikelet|blini|okonomiyaki",
  waffles: "waffle|waffles",
  "b:acai": "acai bowl|acai|smoothie bowl",
  // grains
  rice: "rice|white rice|basmati|basmati rice|jasmine rice|steamed rice|sticky rice|sushi rice|coconut rice",
  brownrice: "brown rice|wild rice",
  friedrice: "fried rice|nasi goreng|egg fried rice|special fried rice|pilaf|biryani|jambalaya",
  paella: "paella",
  "b:risotto": "risotto|orzo",
  grains: "quinoa|couscous|bulgur|barley|freekeh|farro|polenta|tabbouleh|millet|buckwheat",
  "b:spaghetti": "spaghetti|linguine|fettuccine|tagliatelle|aglio e olio",
  "b:creamypasta": "pasta|penne|macaroni|carbonara|spaghetti carbonara|alfredo|mac and cheese|macaroni cheese|macaroni and cheese|pasta bake|tortellini|ravioli|fusilli|tuna pasta|chicken pasta",
  "b:bolognese": "bolognese|spaghetti bolognese|spag bol|spaghetti and meatballs|ragu|arrabbiata|napoletana|marinara pasta|pasta with tomato sauce|lentil bolognese",
  "b:pesto": "pesto pasta|pasta pesto|pasta with pesto|chicken pesto pasta",
  lasagne: "lasagne|lasagna|moussaka|cannelloni|eggplant parmigiana|enchilada|enchiladas",
  gnocchi: "gnocchi",
  "b:noodles": "noodles|egg noodles|stir fry|stir-fry|stirfry|pad thai|chow mein|lo mein|udon|soba|singapore noodles|instant noodles|chop suey|hokkien noodles|rice noodles|mee goreng",
  "b:ramen": "ramen|miso ramen|wonton soup",
  "b:pho": "pho|noodle soup|chicken noodle soup|beef pho",
  "b:laksa": "laksa|tom yum|khao soi",
  // out of the hand
  burger: "burger|hamburger|cheeseburger|big mac|whopper|slider|cheese burger|beef burger|chicken burger|veggie burger|double cheeseburger",
  hotdog: "hot dog|hotdog|sausage sizzle|frankfurter",
  pizza: "pizza|margherita|calzone|flatbread",
  wrap: "wrap|chicken wrap|falafel wrap|kebab|doner|gyros|souvlaki|shawarma|tortilla|pita|pitta|naan|roti|chapati|flour tortilla|tortilla / wrap|rice paper roll|rice paper rolls|yiros|pita bread|naan bread",
  burrito: "burrito|breakfast burrito",
  "b:burritobowl": "burrito bowl|taco bowl|chicken bowl|rice bowl|buddha bowl|nourish bowl",
  taco: "taco|tacos|tostada|fajita|fajitas",
  sandwich: "sandwich|toastie|sanger|sub|panini|toasted sandwich|blt|club sandwich|cheese sandwich|grilled cheese|jaffle",
  quesadilla: "quesadilla",
  nachos: "nachos",
  sushi: "sushi|sushi roll|sushi rolls|nigiri|maki|sashimi|onigiri|hand roll|sushi hand roll",
  dumplings: "dumpling|dumplings|gyoza|dim sum|wonton|potsticker|potstickers|pierogi|momo|bao|bao bun|steamed bun",
  springrolls: "spring roll|spring rolls|egg roll|samosa|samosas",
  sausageroll: "sausage roll|sausage rolls",
  pie: "pie|meat pie|beef pie|pot pie|chicken pie|pasty|pastie|empanada|tart",
  quiche: "quiche",
  shepherd: "shepherds pie|shepherd's pie|cottage pie|fish pie",
  falafel: "falafel|falafels|arancini|croquette|fritter|fritters",
  // soup and bowls
  "b:soup": "soup|pumpkin soup|carrot soup|sweet potato soup",
  "b:tomatosoup": "tomato soup|gazpacho|borscht",
  "b:vegsoup": "vegetable soup|minestrone|chicken soup|broth|miso soup|lentil soup|chowder",
  "b:greensoup": "pea soup|broccoli soup|green soup|spinach soup",
  "b:curry": "curry|chickpea curry|vegetable curry|massaman|chana masala|korma|green curry|red curry|yellow curry|tagine",
  "b:chickencurry": "butter chicken|chicken curry|tikka masala|chicken tikka masala|beef curry|lamb curry|vindaloo|rogan josh|beef rendang|rendang|satay chicken|fish curry|prawn curry|katsu curry",
  "b:dal": "dal|daal|dhal|dahl|lentil curry",
  "b:stew": "stew|casserole|beef stew|goulash|stroganoff|beef stroganoff|slow cooked beef|pulled pork|beef cheeks|hotpot|ratatouille|osso buco",
  "b:chilli": "chilli|chili|chilli con carne|chili con carne|shakshuka",
  "b:salad": "salad|green salad|side salad|garden salad|caesar salad|chicken salad|greek salad|tuna salad|cobb salad|nicoise|salad bowl|salmon salad|noodle salad|mixed salad",
  "b:poke": "poke bowl|poke|salmon bowl|sushi bowl|tuna bowl",
  "b:fruitsalad": "fruit salad|fruit|mixed fruit|fruit bowl|fruit platter",
  "cabbage+carrot": "coleslaw|slaw|kimchi|sauerkraut",
  potato: "potato|potatoes|boiled potato|boiled potatoes|baby potatoes|new potatoes|potato salad|baked potato|jacket potato",
  mash: "mash|mashed potato|mashed potatoes",
  wedges: "wedges|potato wedges|roast potato|roast potatoes|hash brown|hash browns|rosti",
  sweetpotato: "sweet potato|sweet potatoes|kumara|yam",
  fries: "fries|chips|hot chips|french fries|sweet potato fries",
  "chicken+wedges+peas+carrot": "roast dinner|sunday roast|roast",
  "crumbed+fries+lemon": "fish and chips|fish & chips",
  // meat, fish, plants
  chicken: "chicken|chicken breast|chicken thigh|grilled chicken|chicken fillet|chicken strips|roast chicken|rotisserie chicken|duck|chicken tenderloin|bbq chicken",
  drumstick: "drumstick|chicken drumstick|chicken wing|chicken wings|wings|chicken leg|fried chicken|kfc|drumsticks",
  nuggets: "nugget|nuggets|chicken nuggets|popcorn chicken|karaage",
  crumbed: "schnitzel|chicken schnitzel|parma|parmigiana|chicken parma|chicken parmigiana|katsu|battered fish|fried fish|fish fingers|fish finger|crumbed fish|crumbed chicken|chicken kiev",
  turkey: "turkey|turkey breast|sliced chicken|deli chicken|chicken slices",
  steak: "steak|beef|sirloin|rump|scotch fillet|eye fillet|roast beef|lamb|lamb chop|lamb cutlet|kangaroo|venison|beef jerky|jerky|biltong|liver|lamb leg",
  pork: "pork|pork chop|pork loin|pork belly|veal|ribs|pork ribs",
  mince: "mince|beef mince|ground beef|turkey mince|minced beef|taco meat|pork mince",
  meatballs: "meatball|meatballs|rissole|rissoles|kofta|burger patty|patty|patties",
  bacon: "bacon|pancetta|prosciutto|turkey bacon",
  ham: "ham|sliced ham|leg ham|mortadella|deli meat",
  salami: "salami|pepperoni|chorizo",
  sausage: "sausage|sausages|bratwurst|snag|pork sausage|chicken sausage",
  salmon: "salmon|smoked salmon|trout|salmon fillet|ocean trout",
  whitefish: "fish|cod|barramundi|snapper|white fish|tilapia|haddock|basa|sole|flathead|hake|sea bass|fish fillet|calamari|squid|scallops",
  tuna: "tuna|tinned tuna|canned tuna|tuna in water|crab",
  prawns: "prawn|prawns|shrimp|shrimps|lobster|garlic prawns|mussels|seafood",
  sardines: "sardine|sardines|anchovy|anchovies|mackerel|herring",
  tofu: "tofu|silken tofu|fried tofu|seitan",
  tempeh: "tempeh",
  lentils: "lentil|lentils",
  chickpeas: "chickpea|chickpeas|garbanzo|garbanzo beans|roasted chickpeas",
  blackbeans: "black bean|black beans",
  kidneybeans: "kidney bean|kidney beans|red beans|beans|mixed beans|refried beans|pinto beans",
  bakedbeans: "baked bean|baked beans",
  "bakedbeans+toast": "beans on toast|baked beans on toast",
  edamame: "edamame",
  hummus: "hummus|houmous|baba ganoush|tahini|dip",
  // vegetables
  broccoli: "broccoli|broccolini|greens",
  cauliflower: "cauliflower",
  leaves: "leaves|salad leaves|lettuce|rocket|arugula|mixed leaves|iceberg|romaine|cos lettuce|salad greens|basil|coriander|parsley|herbs|mint",
  spinach: "spinach|kale|silverbeet|chard|bok choy|pak choy|baby spinach|seaweed",
  cabbage: "cabbage|brussels sprouts|brussels sprout|artichoke",
  greenbeans: "green beans|green bean|snow peas|sugar snap peas|snap peas",
  asparagus: "asparagus",
  peas: "peas|green peas|pea",
  corn: "corn|sweet corn|corn cob|corn on the cob|sweetcorn",
  carrot: "carrot|carrots|baby carrots|parsnip",
  tomato: "tomato|tomatoes|cherry tomatoes|cherry tomato|sun-dried tomatoes",
  cucumber: "cucumber|pickle|pickles|gherkin|gherkins",
  zucchini: "zucchini|courgette",
  capsicum: "capsicum|pepper|bell pepper|peppers|red pepper",
  onion: "onion|onions|red onion|onion rings|leek|spring onion|shallot|garlic",
  mushroom: "mushroom|mushrooms",
  pumpkin: "pumpkin|squash|butternut|butternut squash|roast pumpkin",
  beetroot: "beetroot|beet|beets|radish",
  eggplant: "eggplant|aubergine",
  celery: "celery|fennel|rhubarb",
  mixedveg: "mixed vegetables|vegetables|veggies|veg|vegies|frozen vegetables|steamed vegetables|roast vegetables|stir fry vegetables",
  avocado: "avocado|avo",
  guacamole: "guacamole|smashed avocado|smashed avo|guac",
  // fruit
  banana: "banana|plantain",
  apple: "apple|red apple",
  greenapple: "green apple|granny smith",
  pear: "pear|nashi|fig|guava",
  peach: "peach|nectarine|apricot|plum|persimmon",
  orange: "orange|blood orange",
  mandarin: "mandarin|clementine|tangerine|satsuma",
  grapefruit: "grapefruit",
  lemon: "lemon",
  lime: "lime",
  strawberries: "strawberry|strawberries",
  blueberries: "blueberry|blueberries|blackberry|blackberries|blackcurrant",
  raspberries: "raspberry|raspberries|cranberry|cranberries|dried cranberries",
  berries: "berries|mixed berries|frozen berries|berry",
  grapes: "grape|grapes",
  cherries: "cherry|cherries",
  watermelon: "watermelon",
  pineapple: "pineapple",
  mango: "mango|papaya|pawpaw|rockmelon|cantaloupe|honeydew|melon|passionfruit",
  kiwi: "kiwi|kiwifruit|kiwi fruit|dragon fruit",
  dates: "date|dates|medjool|medjool dates|prune|prunes",
  raisins: "raisin|raisins|sultana|sultanas|currants|dried fruit",
  // nuts, seeds, fats, sauces
  almonds: "almond|almonds|brazil nuts|pecans|pecan",
  peanuts: "peanut|peanuts",
  cashews: "cashew|cashews",
  walnuts: "walnut|walnuts|hazelnuts|macadamias|macadamia",
  nuts: "nut|nuts|mixed nuts|trail mix|pistachios|pistachio",
  seeds: "seed|seeds|chia|chia seeds|flaxseed|linseed|sunflower seeds|pumpkin seeds|pepitas|sesame seeds|hemp seeds",
  peanutbutter: "peanut butter|almond butter|cashew butter|nut butter|biscoff spread",
  choccream: "nutella|chocolate spread|vegemite|marmite|hazelnut spread|chocolate mousse|chocolate pudding|mousse|chocolate yoghurt",
  honey: "honey|maple syrup|syrup|golden syrup|agave|caramel sauce",
  jam: "jam|marmalade|jelly|cranberry sauce|fruit spread",
  mayo: "mayonnaise|mayo|aioli|ranch|caesar dressing|tartare sauce|hollandaise|salad dressing|dressing|bechamel",
  ketchup: "ketchup|tomato sauce|sriracha|sweet chilli sauce|hot sauce|chilli sauce",
  mustard: "mustard|curry powder|honey mustard",
  sauce: "sauce|gravy|bbq sauce|barbecue sauce|satay sauce|peanut sauce|teriyaki sauce|hoisin sauce|oyster sauce",
  redsauce: "salsa|pasta sauce|marinara|marinara sauce|tomato pasta sauce|tomato paste|passata|tinned tomatoes|canned tomatoes|crushed tomatoes",
  greensauce: "pesto|basil pesto|chimichurri|salsa verde",
  soy: "soy sauce|tamari|fish sauce|balsamic|vinegar|worcestershire",
  oil: "olive oil|oil|vegetable oil|coconut oil|canola oil|sesame oil|cooked in oil",
  sugar: "sugar|sweetener|stevia",
  powder: "protein powder|whey|whey protein|whey protein powder|flour|collagen|casein|pea protein|creatine|protein",
  // sweets and snacks
  darkchoc: "dark chocolate|chocolate|cocoa|cacao",
  choc: "milk chocolate|white chocolate|chocolates|easter egg",
  chocbar: "chocolate bar|candy bar|mars bar|snickers|twix|kitkat|kit kat|picnic|tim tam|tim tams",
  proteinbar: "protein bar",
  mueslibar: "muesli bar|granola bar|cereal bar|nut bar|bar|flapjack",
  cookie: "cookie|cookies|chocolate chip cookie|choc chip cookie|anzac biscuit",
  biscuit: "biscuit|biscuits|shortbread|shortbread biscuit|digestive|digestives|wafer|gingerbread",
  crackers: "cracker|crackers|crispbread|vita-weat|ryvita|matzo|cruskits",
  ricecake: "rice cake|rice cakes|corn thins|corn cakes|rice crackers",
  crisps: "crisps|potato chips|potato crisps|chips / crisps|pringles|potato chips / crisps",
  tortillachips: "tortilla chips|corn chips|doritos|pita chips",
  pretzels: "pretzel|pretzels",
  popcorn: "popcorn",
  doughnut: "doughnut|donut|doughnuts|donuts|cronut|churros",
  muffin: "muffin|cupcake|blueberry muffin|friand",
  cake: "cake|birthday cake|sponge|carrot cake|chocolate cake|lamington|pavlova|tiramisu|trifle|cinnamon roll|cinnamon scroll|mud cake",
  cheesecake: "cheesecake",
  brownie: "brownie|slice|fudge|rocky road|sticky date pudding|pudding",
  bananabread: "banana bread|loaf|zucchini bread|fruit cake|pound cake",
  appletart: "apple pie|apple crumble|crumble|apple tart|fruit tart|baklava|custard tart|pumpkin pie|strudel",
  scone: "scone|scones",
  candy: "lolly|lollies|candy|sweets|gummy bears|gummies|marshmallow|marshmallows|liquorice|toffee|caramel|chewing gum",
  // drinks
  "d:coffee": "coffee|black coffee|long black|espresso|americano|filter coffee|short black|instant coffee|coffee, black",
  "d:whitecoffee": "flat white|latte|white coffee|coffee with milk|piccolo|macchiato|cortado|oat latte|latte / flat white|oat flat white|almond latte|skinny latte|latte / flat white / cappuccino",
  "d:cappuccino": "cappuccino|chai|chai latte|babyccino",
  "d:mocha": "mocha",
  "d:hotchoc": "hot chocolate|hot cocoa|milo|drinking chocolate",
  "d:tea": "tea|black tea|english breakfast tea|earl grey|herbal tea|rooibos|chamomile tea|peppermint tea",
  "d:greentea": "green tea|matcha|matcha latte",
  "d:icedcoffee": "iced coffee|iced latte|cold brew|frappe|iced chocolate|frappuccino|bubble tea|iced tea",
  "d:milk": "milk|oat milk|almond milk|soy milk|skim milk|whole milk|coconut milk|rice milk|buttermilk|lactose free milk",
  "d:shake": "shake|protein shake|milkshake|thickshake|vanilla milkshake|gym shake|up and go",
  "d:chocshake": "chocolate milk|chocolate milkshake|chocolate shake|chocolate protein shake",
  "d:berryshake": "berry smoothie|smoothie|strawberry smoothie|strawberry milk|strawberry milkshake|mixed berry smoothie|blueberry smoothie",
  "d:bananashake": "banana smoothie|banana shake|banana milkshake|mango smoothie|mango lassi|lassi|eggnog|pina colada",
  "d:greenshake": "green smoothie|green juice",
  "d:juice": "juice|orange juice|oj|carrot juice|mango juice",
  "d:applejuice": "apple juice|pear juice|coconut water|kombucha|ginger beer|ginger ale|energy drink|red bull|sports drink|gatorade|powerade",
  "d:redjuice": "tomato juice|cranberry juice|grape juice|cordial|bloody mary",
  "d:cola": "coke|cola|pepsi|diet coke|coke zero|coke no sugar|root beer|dr pepper|soft drink|soda|rum and coke",
  "d:fizzy": "lemonade|sprite|tonic|tonic water|gin and tonic|g&t|soda water|sparkling water|mineral water|lime soda|squash drink",
  "d:water": "water",
  "d:beer": "beer|lager|ale|stout|ipa|cider|pilsner|shandy|guinness",
  "d:wine": "wine|red wine|shiraz|merlot|pinot noir|cabernet|sangria|mulled wine|port",
  "d:whitewine": "white wine|champagne|prosecco|sauvignon blanc|chardonnay|sparkling wine|riesling|pinot grigio|sparkling",
  "d:pinkdrink": "rose|rose wine|cosmopolitan|aperol spritz|spritz|strawberry daiquiri",
  "d:cocktail": "cocktail|margarita|mojito|martini|daiquiri|gimlet",
  "d:spirit": "whisky|whiskey|gin|vodka|rum|tequila|brandy|spirits|bourbon|baileys|liqueur|cognac",
  "-": "salt|pepper powder|stock|spices|vitamin|multivitamin|supplement|ice|quick add",
};

const plain = (s: string) =>
  ` ${s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9&]+/g, " ")
    .trim()} `;

const one = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const key = (s: string) => plain(s).trim().split(" ").map(one).join(" ");

let index: Map<string, string> | null = null;
let longest = 1;
function names(): Map<string, string> {
  if (!index) {
    index = new Map();
    for (const [art, list] of Object.entries(TABLE))
      for (const n of list.split("|")) {
        const k = key(n);
        if (!index.has(k)) index.set(k, art);
        longest = Math.max(longest, k.split(" ").length);
      }
  }
  return index;
}

/** The drawing for one stretch of words: what ends last, and of those the longest. */
function lastIn(words: string[]): string | null {
  const all = names();
  for (let end = words.length; end > 0; end--)
    for (let len = Math.min(longest, end); len > 0; len--) {
      const hit = all.get(words.slice(end - len, end).join(" "));
      if (hit) return hit;
    }
  return null;
}

const cache = new Map<string, string[]>();

/** The drawings for a food's name, or [] when nobody drew it. "-": nothing to draw. */
export function drawn(name: string): string[] {
  const known = cache.get(name);
  if (known) return known;
  const whole = names().get(key(name));
  let out: string[] = [];
  if (whole) out = whole.split("+");
  else {
    // "Toast with butter", "Chicken, rice and broccoli": each of them. A comma
    // in a food's own name ("Milk, reduced fat") only adds to what it is.
    const bare = name.toLowerCase().replace(/\([^)]*\)/g, " ");
    const parts = bare.split(/,.*\b(and|with)\b/.test(bare) ? /,|\band\b|\bwith\b|&|\+/ : /\band\b|\bwith\b|&|\+/);
    for (const part of parts.slice(0, 5)) {
      const bits = part.split(/[,/]/);
      const hit = bits.map((b) => lastIn(key(b).split(" "))).find(Boolean) ?? lastIn(key(part).split(" "));
      if (hit) out.push(...hit.split("+"));
    }
    out = [...new Set(out)];
  }
  if (cache.size > 4000) cache.clear();
  cache.set(name, out);
  return out;
}

export const everyName = (): string[] => Object.values(TABLE).flatMap((x) => x.split("|"));
export const everyArt = (): string[] => [...new Set(Object.keys(TABLE).flatMap((x) => x.split("+")))];
