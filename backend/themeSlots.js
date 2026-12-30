// Id tema yang boleh disimpan di pengaturan (display.theme). Harus sama dengan frontend/src/theme/slotMeta.js
// (dijaga oleh test/theme-settings.js). 4 warna pertama (primary, secondary, ink, onPrimary) disimpan di display.colors (warna lama),
// jadi di display.theme.colors hanya ada warna tambahan.
module.exports = {
  COLOR_IDS: ["primaryDeep", "muted", "accent", "accentSoft", "accentInk", "flash"],
  LEGACY_COLOR_IDS: ["primary", "secondary", "ink", "onPrimary"],
  FONT_IDS: ["display", "body", "mono"],
  SLOT_IDS: ["bg", "bgPort", "decorWelcome", "decorWelcomePort", "decorTemplate", "decorTemplatePort", "decorSesi", "decorSesiPort", "startButton"],
};
