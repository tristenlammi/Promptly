export const LANGUAGES: [code: string, name: string][] = [
  ["en", "English"], ["ar", "Arabic"], ["zh", "Chinese (Simplified)"], ["cs", "Czech"], ["da", "Danish"], ["nl", "Dutch"], ["fi", "Finnish"], ["fr", "French"], ["de", "German"], ["el", "Greek"], ["he", "Hebrew"], ["hi", "Hindi"], ["id", "Indonesian"], ["it", "Italian"],
  ["ja", "Japanese"], ["ko", "Korean"], ["no", "Norwegian"], ["pl", "Polish"], ["pt", "Portuguese"], ["ro", "Romanian"], ["ru", "Russian"], ["es", "Spanish"], ["sv", "Swedish"], ["th", "Thai"], ["tr", "Turkish"], ["uk", "Ukrainian"], ["vi", "Vietnamese"],
];

/** The language the person reads: what they chose, or the app's. */
export function ownLanguage(chosen: string): [code: string, name: string] {
  return LANGUAGES.find(([, n]) => n === chosen) ?? LANGUAGES.find(([c]) => c === navigator.language.slice(0, 2)) ?? LANGUAGES[0]!;
}
