import i18n from 'i18next';
import resources from './i18nResources.js';

function resolveLanguage(rawLang) {
  if (!rawLang || typeof rawLang !== 'string') return 'en';
  const normalized = rawLang.trim().toLowerCase().replace(/_/g, '-');
  if (normalized === 'vi' || normalized.indexOf('vi-') === 0) {
    return 'vi';
  }
  return 'en';
}

const rawLang =
  (typeof window !== 'undefined' && window.yt && window.yt.config_ && window.yt.config_.HL) ||
  (typeof navigator !== 'undefined' && (navigator.language || (navigator.languages && navigator.languages[0])));

InitI18next(resolveLanguage(rawLang));

function InitI18next(lng) {
  i18n
    .init({
      lng,
      fallbackLng: 'en',
      resources,
      debug: false,
      interpolation: {
        escapeValue: false,
      }
    });
}
export default i18n;
