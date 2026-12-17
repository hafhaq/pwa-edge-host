export interface LanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
  speechLang: string;
}

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
  { code: 'en', label: 'English', nativeLabel: 'English', speechLang: 'en-US' },
  { code: 'es', label: 'Spanish', nativeLabel: 'Español', speechLang: 'es-ES' },
  { code: 'ja', label: 'Japanese', nativeLabel: '日本語', speechLang: 'ja-JP' },
  { code: 'fr', label: 'French', nativeLabel: 'Français', speechLang: 'fr-FR' },
  { code: 'ko', label: 'Korean', nativeLabel: '한국어', speechLang: 'ko-KR' },
  { code: 'zh', label: 'Mandarin', nativeLabel: '中文', speechLang: 'zh-CN' },
  { code: 'de', label: 'German', nativeLabel: 'Deutsch', speechLang: 'de-DE' },
  { code: 'ar', label: 'Arabic', nativeLabel: 'العربية', speechLang: 'ar-SA' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', speechLang: 'hi-IN' },
  { code: 'pt', label: 'Portuguese', nativeLabel: 'Português', speechLang: 'pt-BR' },
  { code: 'it', label: 'Italian', nativeLabel: 'Italiano', speechLang: 'it-IT' },
  { code: 'ru', label: 'Russian', nativeLabel: 'Русский', speechLang: 'ru-RU' },
] as const;

const LANGUAGE_MAP = new Map<string, LanguageOption>(
  SUPPORTED_LANGUAGES.map((lang) => [lang.code, lang]),
);

export function normalizeLanguageCode(raw: unknown, fallback = 'en'): string {
  if (typeof raw !== 'string') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase().slice(0, 5).split('-')[0] ?? '';
  return LANGUAGE_MAP.has(normalized) ? normalized : fallback;
}

export function getLanguageLabel(code: string): string {
  return LANGUAGE_MAP.get(code)?.label ?? code.toUpperCase();
}
