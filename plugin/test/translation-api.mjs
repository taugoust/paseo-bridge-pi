/** Minimal public translation API for compiled plugin harnesses. */
export const translationApi = {
  defineTranslations: (definition) => definition,
  useTranslation: (messages) => ({
    locale: "en",
    t: (key, values = {}) =>
      messages.resources.en[key].replace(/{{([a-zA-Z]+)}}/g, (match, name) =>
        values[name] === undefined ? match : String(values[name]),
      ),
  }),
};
