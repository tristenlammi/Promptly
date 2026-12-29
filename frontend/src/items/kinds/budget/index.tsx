import { Wallet } from "lucide-react";

import type { ItemModule } from "@/items/types";

import { BudgetPage } from "./BudgetPage";
import type { BudgetData } from "./types";

/*
 * Budget: one number, "free to spend until payday", and one page around it.
 * How it's worked out is the server's (backend .../budget/money.py).
 */
const budgetModule: ItemModule<BudgetData> = {
  kind: "budget",
  icon: Wallet,
  bare: true,
  tabs: [{ id: "now", label: "Budget", icon: Wallet, View: BudgetPage }],
};

export default budgetModule;
