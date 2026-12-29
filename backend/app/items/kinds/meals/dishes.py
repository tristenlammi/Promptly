"""Everyday dishes with a usual size, for "a burger" typed into the box: an
answer at once, with what it assumes ("usual size"), shown as the guess it is.

Rounded, typical values for one ordinary home or café portion. Only names that
mean one thing are here; anything else goes to a model, or is asked about. The
person's own foods, meals and earlier entries always come before this list.

Row: names (first is shown), portion, grams, kcal, protein, carbs, fat, fibre,
sodium mg, what it assumes.
"""
from __future__ import annotations

from functools import lru_cache

# fmt: off
_ROWS: list[tuple] = [
    ("Burger|hamburger|beef burger|homemade burger", "1 burger", 220, 540, 28, 40, 29, 2, 850, "a usual size one, single patty"),
    ("Cheeseburger|cheese burger", "1 burger", 235, 610, 32, 41, 35, 2, 1050, "a usual size one, single patty and a slice of cheese"),
    ("Double cheeseburger|double burger", "1 burger", 320, 850, 50, 42, 54, 2, 1400, "two patties and two slices of cheese"),
    ("Chicken burger|chicken sandwich burger", "1 burger", 220, 520, 28, 46, 24, 2, 950, "a crumbed fillet with a little mayo"),
    ("Veggie burger|vegetarian burger|vege burger", "1 burger", 220, 450, 18, 52, 18, 7, 850, "a usual size one"),
    ("Hot dog|hotdog", "1 hot dog", 130, 350, 13, 27, 21, 1, 950, "one sausage in a roll"),
    ("Sausage roll", "1 roll", 130, 400, 11, 32, 25, 2, 750, "a bakery size one"),
    ("Meat pie|beef pie|pie", "1 pie", 175, 450, 15, 38, 26, 2, 750, "one hand-size pie"),
    ("Sandwich", "1 sandwich", 180, 380, 18, 40, 16, 3, 750, "two slices of bread, a meat or cheese filling"),
    ("Ham sandwich|ham and cheese sandwich|ham and salad sandwich", "1 sandwich", 170, 370, 21, 36, 16, 3, 1050, "two slices of bread, ham and cheese"),
    ("Cheese sandwich", "1 sandwich", 140, 380, 17, 34, 20, 3, 700, "two slices of bread, butter and cheese"),
    ("Chicken sandwich|chicken and salad sandwich|chicken salad sandwich", "1 sandwich", 210, 400, 28, 38, 14, 3, 750, "two slices of bread, a little mayo"),
    ("Tuna sandwich", "1 sandwich", 190, 380, 24, 36, 15, 3, 750, "two slices of bread, a little mayo"),
    ("Egg sandwich|egg mayo sandwich", "1 sandwich", 180, 400, 17, 35, 21, 3, 700, "two slices of bread, two eggs with mayo"),
    ("BLT|bacon sandwich|bacon roll|bacon and egg roll", "1 sandwich", 190, 460, 22, 38, 24, 3, 1150, "two slices of bread, three rashers"),
    ("Peanut butter sandwich|peanut butter and jam sandwich|peanut butter and jelly sandwich|pb&j", "1 sandwich", 110, 390, 13, 48, 17, 4, 420, "two slices of bread, two spoons of peanut butter"),
    ("Toastie|cheese toastie|ham and cheese toastie|toasted sandwich|grilled cheese|grilled cheese sandwich", "1 toastie", 160, 440, 21, 37, 23, 3, 1050, "two slices of bread, cheese and a little butter"),
    ("Avocado toast|avo toast|avocado on toast|avo on toast|smashed avo", "2 slices", 200, 380, 10, 40, 20, 10, 500, "two slices, half an avocado"),
    ("Beans on toast", "2 slices", 290, 380, 17, 64, 5, 12, 1050, "two slices, half a can of beans"),
    ("Eggs on toast|egg on toast|poached eggs on toast|scrambled eggs on toast", "2 slices", 200, 400, 21, 36, 19, 4, 650, "two eggs, two slices with a little butter"),
    ("Eggs benedict|eggs benny", "1 plate", 280, 650, 28, 34, 44, 2, 1400, "two eggs with hollandaise"),
    ("French toast", "2 slices", 170, 430, 14, 50, 19, 2, 550, "two slices with syrup"),
    ("Full breakfast|full english|english breakfast|big breakfast|fry up|cooked breakfast", "1 plate", 500, 900, 45, 52, 56, 8, 2200, "eggs, bacon, sausage, toast, beans"),
    ("Pancakes|pancake", "1 pancake", 75, 170, 5, 22, 7, 1, 330, "a hand-size one, no toppings"),
    ("Waffle|waffles", "1 waffle", 75, 220, 6, 25, 11, 1, 380, "one round waffle, no toppings"),
    ("Cereal|bowl of cereal|breakfast cereal|cereal with milk", "1 bowl", 240, 250, 9, 45, 4, 3, 280, "a cup of cereal with milk"),
    ("Overnight oats", "1 jar", 300, 380, 15, 55, 11, 8, 120, "half a cup of oats with milk and fruit"),
    ("Smoothie|fruit smoothie|berry smoothie|banana smoothie", "1 glass", 350, 230, 7, 45, 3, 5, 80, "a large glass, fruit and milk"),
    ("Protein shake|shake|protein smoothie", "1 shake", 330, 220, 28, 14, 5, 1, 230, "a scoop of powder with milk"),
    ("Milkshake|thickshake", "1 shake", 350, 420, 11, 60, 15, 1, 250, "a medium one"),
    ("Omelette|omelet|cheese omelette", "1 omelette", 170, 330, 21, 3, 26, 0, 520, "three eggs with a little cheese"),
    ("Quiche", "1 slice", 150, 390, 13, 22, 28, 1, 600, "one slice"),
    ("Salad|garden salad|green salad|side salad", "1 bowl", 150, 90, 2, 8, 6, 3, 180, "greens with a spoon of dressing"),
    ("Caesar salad", "1 bowl", 250, 400, 12, 16, 32, 4, 850, "with dressing, no chicken"),
    ("Chicken salad|chicken caesar salad", "1 bowl", 330, 430, 36, 14, 26, 4, 850, "a palm of chicken, with dressing"),
    ("Greek salad", "1 bowl", 250, 250, 7, 12, 20, 4, 800, "with feta and olive oil"),
    ("Poke bowl", "1 bowl", 450, 620, 32, 78, 20, 6, 1300, "rice, fish, a spoon of sauce"),
    ("Burrito", "1 burrito", 400, 780, 38, 88, 30, 11, 1700, "a large one with meat, rice and beans"),
    ("Burrito bowl", "1 bowl", 480, 680, 38, 72, 26, 13, 1500, "rice, beans and meat"),
    ("Taco|tacos", "1 taco", 100, 210, 10, 18, 11, 3, 380, "one small taco with meat"),
    ("Quesadilla", "1 quesadilla", 180, 510, 24, 40, 28, 3, 1100, "one folded tortilla with cheese"),
    ("Nachos", "1 plate", 300, 780, 25, 72, 44, 10, 1300, "a plate for one, with cheese"),
    ("Kebab|doner kebab|doner|gyros|yiros|shawarma", "1 kebab", 350, 720, 38, 62, 35, 5, 1700, "a wrap with meat and sauce"),
    ("Wrap|chicken wrap|chicken salad wrap", "1 wrap", 240, 450, 28, 42, 18, 4, 950, "one large wrap with chicken"),
    ("Falafel wrap|falafel", "1 wrap", 280, 540, 17, 66, 24, 11, 1050, "one large wrap with sauce"),
    ("Fish and chips", "1 serve", 420, 950, 38, 92, 46, 8, 1000, "one fillet and a small serve of chips"),
    ("Battered fish|fried fish", "1 fillet", 170, 400, 25, 26, 21, 1, 700, "one fillet"),
    ("Fish fingers|fish sticks|fish finger|fish stick", "1 finger", 28, 65, 3.5, 5.5, 3.2, 0.3, 110, "one finger"),
    ("Chicken schnitzel|schnitzel|crumbed chicken", "1 schnitzel", 200, 480, 40, 24, 25, 1, 800, "one fillet, fried"),
    ("Chicken parmigiana|chicken parmi|chicken parma|chicken parmesan|parmi|parma", "1 parmi", 300, 650, 52, 30, 36, 3, 1300, "one fillet, without the chips"),
    ("Fried chicken|kfc", "2 pieces", 200, 520, 38, 18, 33, 1, 1200, "two pieces"),
    ("Chicken wings|chicken wing|wings|buffalo wings", "1 wing", 45, 125, 10, 1, 9, 0, 160, "one wing, no dip"),
    ("Roast chicken|rotisserie chicken", "1 serve", 140, 290, 36, 0, 16, 0, 420, "a quarter chicken with skin"),
    ("Roast dinner|sunday roast|roast", "1 plate", 500, 750, 45, 62, 34, 9, 900, "meat, potatoes, vegetables and gravy"),
    ("Steak and chips|steak and fries|steak frites", "1 plate", 400, 850, 55, 55, 44, 6, 700, "a palm-size steak and a serve of chips"),
    ("Stir fry|stir-fry|chicken stir fry|beef stir fry|veggie stir fry", "1 plate", 400, 430, 32, 38, 16, 6, 1200, "with sauce, without rice"),
    ("Curry|chicken curry|beef curry", "1 bowl", 350, 480, 32, 18, 31, 4, 1100, "a creamy one, without rice"),
    ("Curry and rice|curry with rice|chicken curry and rice|chicken curry with rice", "1 plate", 500, 690, 37, 63, 32, 5, 1150, "a cup of rice"),
    ("Butter chicken|tikka masala|chicken tikka masala", "1 bowl", 350, 540, 34, 18, 37, 3, 1200, "without rice"),
    ("Thai green curry|green curry|thai red curry|red curry", "1 bowl", 350, 470, 26, 16, 34, 4, 1200, "with coconut milk, without rice"),
    ("Dal|daal|dhal|lentil curry", "1 bowl", 300, 320, 17, 45, 9, 14, 750, "without rice"),
    ("Pad thai", "1 plate", 400, 700, 27, 88, 27, 5, 1700, "a takeaway serve"),
    ("Ramen", "1 bowl", 600, 600, 28, 72, 22, 5, 2200, "a restaurant bowl"),
    ("Instant noodles|2 minute noodles|two minute noodles|cup noodles", "1 packet", 330, 380, 9, 52, 15, 3, 1500, "one packet"),
    ("Pho", "1 bowl", 650, 430, 30, 58, 8, 3, 1700, "a restaurant bowl"),
    ("Laksa", "1 bowl", 600, 700, 27, 65, 37, 5, 2100, "a restaurant bowl"),
    ("Dumplings|dumpling|gyoza|potstickers", "1 dumpling", 28, 60, 2.7, 7, 2.3, 0.5, 130, "one dumpling, fried"),
    ("Spring roll|spring rolls", "1 roll", 60, 140, 4, 16, 7, 1.5, 280, "one medium roll"),
    ("Sushi roll|sushi hand roll|hand roll", "1 roll", 130, 220, 7, 38, 4, 2, 430, "one hand roll"),
    ("Lasagne|lasagna", "1 slice", 350, 560, 32, 42, 29, 4, 1100, "one square slice"),
    ("Spaghetti carbonara|carbonara|pasta carbonara", "1 bowl", 350, 710, 28, 72, 34, 3, 950, "a dinner bowl"),
    ("Spaghetti bolognese|spag bol|spaghetti bolognaise|bolognese|pasta bolognese", "1 bowl", 400, 580, 32, 70, 18, 6, 850, "a dinner bowl"),
    ("Mac and cheese|macaroni and cheese|macaroni cheese|mac & cheese", "1 bowl", 300, 560, 23, 57, 27, 3, 1050, "a dinner bowl"),
    ("Pesto pasta|pasta pesto|pasta with pesto", "1 bowl", 300, 620, 18, 70, 29, 5, 700, "a dinner bowl"),
    ("Gnocchi", "1 bowl", 300, 460, 13, 76, 11, 5, 900, "a dinner bowl with tomato sauce"),
    ("Risotto|mushroom risotto|chicken risotto", "1 bowl", 350, 520, 14, 68, 19, 3, 950, "a dinner bowl"),
    ("Paella", "1 plate", 400, 560, 34, 66, 17, 4, 1100, "a dinner plate"),
    ("Chilli con carne|chilli|chili|chili con carne", "1 bowl", 350, 410, 31, 32, 17, 11, 950, "without rice"),
    ("Beef stew|stew|casserole|beef casserole", "1 bowl", 400, 430, 34, 30, 19, 5, 950, "a dinner bowl"),
    ("Shepherd's pie|shepherds pie|cottage pie", "1 serve", 350, 470, 26, 40, 23, 5, 850, "one good scoop"),
    ("Chicken soup|chicken noodle soup", "1 bowl", 400, 190, 15, 20, 5, 2, 1100, "one bowl"),
    ("Tomato soup|pumpkin soup|soup|potato soup", "1 bowl", 400, 210, 5, 29, 8, 5, 1000, "one bowl, no bread"),
    ("Pizza|slice of pizza|pizza slice|pepperoni pizza|margherita pizza", "1 slice", 110, 300, 13, 34, 12, 2, 640, "one slice of a large pizza"),
    ("Garlic bread", "1 slice", 40, 150, 3, 17, 8, 1, 260, "one slice"),
    ("Potato salad", "1 scoop", 150, 220, 3, 20, 14, 2, 480, "one good scoop"),
    ("Coleslaw", "1 scoop", 120, 180, 1.5, 13, 14, 2, 270, "one good scoop"),
    ("Roast potatoes|roast potato|roasted potatoes", "1 serve", 160, 240, 4, 38, 8, 4, 300, "four pieces, in oil"),
    ("Wedges|potato wedges", "1 serve", 180, 330, 5, 46, 14, 5, 500, "a small bowl"),
    ("Roast vegetables|roasted vegetables|roast veg|roasted veg|roast veggies", "1 serve", 200, 170, 4, 24, 7, 6, 250, "in a little oil"),
    ("Vegetables|veggies|veg|steamed vegetables|steamed veggies", "1 serve", 150, 65, 3.5, 11, 0.6, 5, 50, "two handfuls, no butter"),
    ("Fruit salad", "1 bowl", 200, 110, 1.5, 27, 0.5, 4, 5, "one bowl"),
    ("Yogurt and granola|yoghurt and granola|granola and yogurt|granola and yoghurt|granola bowl|muesli and yoghurt", "1 bowl", 250, 360, 16, 45, 13, 5, 130, "a small pot of yogurt, a handful of granola"),
    ("Acai bowl", "1 bowl", 350, 450, 7, 78, 13, 9, 60, "with granola and banana"),
    ("Cake|chocolate cake|birthday cake|slice of cake", "1 slice", 100, 370, 5, 51, 17, 2, 300, "one slice, with icing"),
    ("Cheesecake", "1 slice", 125, 400, 7, 32, 28, 1, 380, "one slice"),
    ("Carrot cake", "1 slice", 110, 420, 5, 50, 23, 2, 340, "one slice, with icing"),
    ("Banana bread", "1 slice", 80, 260, 4, 40, 9, 2, 240, "one thick slice"),
    ("Brownie|chocolate brownie", "1 brownie", 60, 250, 3, 32, 13, 2, 140, "one square"),
    ("Apple pie|apple crumble|crumble", "1 serve", 150, 370, 3, 55, 16, 3, 280, "one slice, no cream"),
    ("Scone|scones", "1 scone", 70, 240, 5, 36, 8, 1, 380, "one, before jam and cream"),
    ("Biscuit|biscuits|cookies|plain biscuit", "1 biscuit", 15, 70, 1, 10, 3, 0.3, 55, "one plain biscuit"),
    ("Tim tam|tim tams|chocolate biscuit|chocolate biscuits", "1 biscuit", 19, 95, 1, 12, 5, 0.3, 40, "one chocolate biscuit"),
    ("Chocolate bar|candy bar", "1 bar", 50, 250, 4, 30, 13, 1, 70, "one ordinary bar"),
    ("Chocolate|piece of chocolate|pieces of chocolate|squares of chocolate|square of chocolate", "1 square", 10, 54, 0.8, 5.9, 3.0, 0.3, 8, "one small square"),
    ("Hot chocolate|hot cocoa", "1 mug", 280, 220, 9, 28, 8, 2, 150, "one mug, with milk"),
    ("Mocha", "1 cup", 300, 240, 9, 30, 9, 2, 140, "a medium one, with milk"),
    ("Chai latte|chai", "1 cup", 300, 210, 8, 31, 6, 0, 120, "a medium one, with milk"),
    ("Iced coffee|iced latte", "1 glass", 350, 170, 8, 18, 7, 0, 120, "a medium one, with milk"),
    ("Tea with milk|cup of tea|white tea|tea with milk and sugar", "1 cup", 250, 20, 1, 2, 1, 0, 15, "a splash of milk, no sugar"),
    ("White coffee|coffee with milk|coffee and milk", "1 cup", 250, 25, 1.3, 2, 1.2, 0, 18, "a splash of milk, no sugar"),
    ("Kombucha", "1 bottle", 330, 60, 0, 14, 0, 0, 20, "one bottle"),
    ("Energy drink|red bull", "1 can", 250, 110, 0, 27, 0, 0, 105, "one small can, with sugar"),
    ("Sports drink|gatorade|powerade", "1 bottle", 600, 150, 0, 36, 0, 0, 270, "one bottle"),
    ("Lemonade|soft drink|soda|sprite|fanta|ginger beer|ginger ale", "1 can", 375, 150, 0, 38, 0, 0, 40, "one can, with sugar"),
    ("Cocktail|margarita|mojito", "1 glass", 180, 200, 0, 18, 0, 0, 20, "one glass"),
    ("Champagne|prosecco|sparkling wine", "1 glass", 150, 120, 0.3, 4, 0, 0, 10, "one glass"),
    ("Cider", "1 bottle", 330, 160, 0, 18, 0, 0, 15, "one bottle"),
    ("Gin and tonic|g&t|gin & tonic", "1 glass", 220, 170, 0, 16, 0, 0, 20, "one shot, ordinary tonic"),
    ("Protein yogurt|protein yoghurt|high protein yogurt|skyr", "1 pot", 160, 110, 17, 7, 0.5, 0, 65, "one small pot"),
    ("Trail mix", "1 handful", 35, 165, 5, 15, 10, 2, 70, "one handful"),
    ("Cheese|slice of cheese", "1 slice", 21, 85, 5.2, 0.3, 7, 0, 130, "one ordinary slice"),
    ("Gravy", "1 serve", 60, 30, 1, 4, 1.2, 0, 330, "a few spoons"),
    ("Poached egg|poached eggs", "1 egg", 50, 72, 6.3, 0.4, 4.8, 0, 145, "one large egg"),
]
# fmt: on

# Words that mean one food in the built-in list, in its everyday portion:
# ref, which serving (its number), how many of those one is.
ALIASES: dict[str, tuple[str, int, float]] = {
    "egg": ("b:egg", 1, 1), "boiled egg": ("b:egg-boiled", 1, 1), "hard boiled egg": ("b:egg-boiled", 1, 1), "fried egg": ("b:egg-fried", 1, 1),
    "scrambled egg": ("b:egg-scrambled", 1, 1), "toast": ("b:bread-white", 1, 1), "bread": ("b:bread-white", 1, 1), "white toast": ("b:bread-white", 1, 1),
    "wholemeal toast": ("b:bread-wholemeal", 1, 1), "brown toast": ("b:bread-wholemeal", 1, 1), "brown bread": ("b:bread-wholemeal", 1, 1), "sourdough": ("b:bread-sourdough", 1, 1),
    "sourdough toast": ("b:bread-sourdough", 1, 1), "chicken": ("b:chicken-breast", 2, 1), "chicken breast": ("b:chicken-breast", 1, 1), "grilled chicken": ("b:chicken-breast", 2, 1), "rice": ("b:rice-white", 1, 1),
    "white rice": ("b:rice-white", 1, 1), "brown rice": ("b:rice-brown", 1, 1), "pasta": ("b:pasta", 1, 1), "spaghetti": ("b:pasta", 1, 1), "noodles": ("b:egg-noodles", 1, 1),
    "milk": ("b:milk-whole", 2, 1), "skim milk": ("b:milk-skim", 2, 1), "yogurt": ("b:yogurt-plain", 2, 1), "greek yogurt": ("b:greek-yogurt-full", 1, 1), "butter": ("b:butter", 3, 1),
    "coffee": ("b:coffee", 1, 1), "black coffee": ("b:coffee", 1, 1), "long black": ("b:coffee", 1, 1), "americano": ("b:coffee", 1, 1), "latte": ("b:latte", 1, 1), "flat white": ("b:latte", 1, 1),
    "cappuccino": ("b:latte", 1, 1), "oat latte": ("b:latte-oat", 1, 1), "oat flat white": ("b:latte-oat", 1, 1), "oat milk latte": ("b:latte-oat", 1, 1), "tea": ("b:tea", 1, 1), "black tea": ("b:tea", 1, 1), "green tea": ("b:tea", 1, 1),
    "coke": ("b:cola", 1, 1), "cola": ("b:cola", 1, 1), "pepsi": ("b:cola", 1, 1), "diet coke": ("b:cola-diet", 1, 1), "coke zero": ("b:cola-diet", 1, 1), "coke no sugar": ("b:cola-diet", 1, 1), "pepsi max": ("b:cola-diet", 1, 1),
    "juice": ("b:orange-juice", 1, 1), "beer": ("b:beer", 1, 1), "wine": ("b:wine-red", 1, 1), "red wine": ("b:wine-red", 1, 1), "white wine": ("b:wine-white", 1, 1),
    "oats": ("b:oatmeal", 1, 1), "porridge": ("b:oatmeal", 1, 1), "oatmeal": ("b:oatmeal", 1, 1), "steak": ("b:steak-sirloin", 1, 1), "salmon": ("b:salmon", 1, 1), "tuna": ("b:tuna-can", 1, 1), "prawns": ("b:shrimp", 1, 1),
    "ham": ("b:ham", 1, 1), "bacon": ("b:bacon", 1, 1), "sausage": ("b:sausage-pork", 1, 1), "chips": ("b:fries", 1, 1), "hot chips": ("b:fries", 1, 1), "fries": ("b:fries", 1, 1), "crisps": ("b:chips", 1, 1),
    "potato": ("b:potato-boiled", 1, 1), "baked potato": ("b:potato-baked", 1, 1), "jacket potato": ("b:potato-baked", 1, 1), "mash": ("b:mashed-potato", 1, 1), "avocado": ("b:avocado", 1, 1), "avo": ("b:avocado", 1, 1),
    "peanut butter": ("b:peanut-butter", 1, 1), "honey": ("b:honey", 1, 1), "jam": ("b:jam", 1, 1), "mayo": ("b:mayonnaise", 1, 1), "mayonnaise": ("b:mayonnaise", 1, 1), "olive oil": ("b:olive-oil", 1, 1), "oil": ("b:olive-oil", 1, 1),
    "ketchup": ("b:ketchup", 1, 1), "tomato sauce": ("b:ketchup", 1, 1), "nuts": ("b:mixed-nuts", 1, 1), "almonds": ("b:almonds", 1, 1), "ice cream": ("b:ice-cream", 2, 2), "salad leaves": ("b:lettuce-romaine", 1, 1),
    "broccoli": ("b:broccoli-cooked", 1, 1), "mushrooms": ("b:mushrooms", 1, 1), "spinach": ("b:spinach", 1, 1), "tofu": ("b:tofu", 1, 1), "protein powder": ("b:whey", 1, 1), "whey": ("b:whey", 1, 1), "protein bar": ("b:protein-bar", 1, 1),
    "wrap bread": ("b:tortilla-flour", 1, 1), "tortilla": ("b:tortilla-flour", 1, 1), "lamb": ("b:lamb", 1, 1), "mince": ("b:beef-mince-85", 1, 1), "mandarin": ("b:mandarin", 1, 1),
}


@lru_cache(maxsize=1)
def dishes() -> dict[str, dict]:
    """Each name (words made plain, as ``match.plain`` does) → its dish."""
    from . import match

    out: dict[str, dict] = {}
    for names, label, grams, kcal, protein, carbs, fat, fibre, sodium, why in _ROWS:
        shown, *others = names.split("|")
        dish = {
            "name": shown, "label": label, "grams": grams, "why": why,
            "n": {"kcal": kcal, "protein": protein, "carbs": carbs, "fat": fat, "fibre": fibre, "sodium": sodium},
        }
        for n in (shown, *others):
            out.setdefault(match.plain(n), dish)
    return out


@lru_cache(maxsize=1)
def aliases() -> dict[str, tuple[str, int, float]]:
    from . import match

    return {match.plain(k): v for k, v in ALIASES.items()}
