// Light or dark, as the computer has it. The stylesheet goes by a class, like all of Promptly's.
const dark = matchMedia("(prefers-color-scheme: dark)");
const wear = () => {
  document.documentElement.classList.toggle("dark", dark.matches);
  document.documentElement.dataset.themed = "";
};
wear();
dark.addEventListener("change", wear);
