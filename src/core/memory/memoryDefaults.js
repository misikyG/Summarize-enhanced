const DEFAULT_SUMMARY_WORD_COUNT = '50-100';
const DEFAULT_SUMMARY_LANGUAGE = 'Traditional Chinese';
const DEFAULT_PAST_SUMMARIES_LIMIT = 3;
const DEFAULT_SUMMARY_HISTORY_DISPLAY_ORDER = 'floor_asc';
const DEFAULT_WORLDBOOK_INSERTION_POSITION = 1;
const DEFAULT_WORLDBOOK_INSERTION_ROLE = 0;
const DEFAULT_WORLDBOOK_INSERTION_DEPTH = 4;
const MAX_WORLDBOOK_INSERTION_DEPTH = 1000;

const SUPPORTED_SUMMARY_LANGUAGES = new Set([
    'Traditional Chinese',
    'Simplified Chinese',
    'English',
    'Japanese',
]);

const DEFAULT_SUMMARY_FORMAT = `Your task is to concisely summarize the story, covering key events and character developments.

# Basic Rules:
- Use {{language}}
- Length: {{length}} words
- Omit unnecessary articles, conjunctions, prepositions, and redundant or atmospheric filler words
- Minimize psychological descriptions; state only objective events
- No asterisks (*), bold text, or curly braces
- Do not repeat information already covered in previous summaries
- Enclose all content in brackets [].

{{#if worldbook}}
<settings>
{{worldbook}}
</settings>
{{/if}}

{{#if summaries}}
# The following are prior summaries:
<summaries>
{{summaries}}
</summaries>
{{/if}}

# Messages to Summarize:
<messages>
{{chat_messages}}
</messages>

# Key Points to Track:
- Plot: cause, process, outcome
- Significant turning points and nicknames can be recorded as appropriate
- Retain the original form of all character names (e.g., Chinese names, English names)
- Include the time range in the summary (e.g., April 3rd to May 31st, or early April, or specify the dates).

# Template:
[content...]`;

const DEFAULT_MEMORY_SETTINGS = {
    source: 'st_api',
    stConnectionProfile: '',
    summaryWordCount: DEFAULT_SUMMARY_WORD_COUNT,
    summaryLanguage: DEFAULT_SUMMARY_LANGUAGE,
    includePastSummaries: true,
    pastSummariesLimit: DEFAULT_PAST_SUMMARIES_LIMIT,
    summaryHistoryDisplayOrder: DEFAULT_SUMMARY_HISTORY_DISPLAY_ORDER,
    summaryFormat: DEFAULT_SUMMARY_FORMAT,
    autoCreateWorldBook: false,
    worldBookLinkToChat: false,
    worldBookMode: 'auto',
    worldBookAutoLinkToChat: true,
    specifiedWorldBook: '',
    worldBookCreatePrimaryKeyword: false,
    worldBookPrimaryKeyword: '',
    worldBookEntryState: 'always',
    worldBookInsertionPosition: DEFAULT_WORLDBOOK_INSERTION_POSITION,
    worldBookInsertionRole: DEFAULT_WORLDBOOK_INSERTION_ROLE,
    worldBookInsertionDepth: DEFAULT_WORLDBOOK_INSERTION_DEPTH,
    worldBookExcludeRecursion: false,
    worldBookPreventRecursion: false,
    scopedWorldBookSettingsByChat: {},
    scopedReferenceWorldBookSettingsByChat: {},
    scopedSpecifiedWorldBookByChat: {},
    scopedSummaryHistoryByChat: {},
    scopedLastSummarizedFloorByChat: {},
    autoSummarize: {
        enabled: false,
        interval: 10,
        messageCount: 10,
        retainFloors: 0,
        lastSummarizedFloor: 0,
    },
    hideFloorsAfterSummary: false,
    pauseChatBeforeSummaryComplete: false,
};

export function cloneValue(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }

    return JSON.parse(JSON.stringify(value));
}

export function mergeDeep(target, source) {
    if (!source || typeof source !== 'object') {
        return target;
    }

    for (const key of Object.keys(source)) {
        const value = source[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) {
                target[key] = {};
            }
            mergeDeep(target[key], value);
            continue;
        }

        target[key] = value;
    }

    return target;
}

export function createDefaultMemorySettings() {
    return cloneValue(DEFAULT_MEMORY_SETTINGS);
}

export function mapLegacyDetailLevelToWordCount(detailLevel) {
    const level = String(detailLevel || '').trim().toLowerCase();
    switch (level) {
        case 'concise':
            return 100;
        case 'detailed':
            return 250;
        case 'normal':
        default:
            return DEFAULT_SUMMARY_WORD_COUNT;
    }
}

export function normalizeSummaryWordCount(value, fallback = DEFAULT_SUMMARY_WORD_COUNT) {
    // 支援範圍格式，例如 "50-100"
    const str = String(value || '').trim();
    const rangeMatch = str.match(/^(\d+)\s*[-~]\s*(\d+)$/);
    if (rangeMatch) {
        const min = Math.max(20, Math.min(5000, Number.parseInt(rangeMatch[1], 10)));
        const max = Math.max(20, Math.min(5000, Number.parseInt(rangeMatch[2], 10)));
        if (min <= max) return `${min}-${max}`;
        return `${max}-${min}`;
    }
    const parsed = Number.parseInt(str, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return fallback;
    }

    return Math.max(20, Math.min(5000, parsed));
}

export function normalizeSummaryLanguage(value, fallback = DEFAULT_SUMMARY_LANGUAGE) {
    const normalizedFallback = SUPPORTED_SUMMARY_LANGUAGES.has(String(fallback || '').trim())
        ? String(fallback || '').trim()
        : DEFAULT_SUMMARY_LANGUAGE;

    const normalized = String(value || '').trim();
    if (!normalized) {
        return normalizedFallback;
    }

    return SUPPORTED_SUMMARY_LANGUAGES.has(normalized)
        ? normalized
        : normalizedFallback;
}

export function normalizePastSummariesLimit(value, fallback = DEFAULT_PAST_SUMMARIES_LIMIT) {
    const parsedFallback = Number.parseInt(fallback, 10);
    const resolvedFallback = parsedFallback === -1
        ? -1
        : (Number.isFinite(parsedFallback) && parsedFallback > 0
            ? Math.min(100, parsedFallback)
            : DEFAULT_PAST_SUMMARIES_LIMIT);

    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
        return resolvedFallback;
    }

    if (parsed === -1) {
        return -1;
    }

    if (parsed < 1) {
        return resolvedFallback;
    }

    return Math.min(100, parsed);
}

export function normalizeSummaryHistoryDisplayOrder(
    value,
    fallback = DEFAULT_SUMMARY_HISTORY_DISPLAY_ORDER,
) {
    const normalizeValue = (input) => {
        const raw = String(input || '').trim().toLowerCase();
        if (!raw) {
            return '';
        }

        if (raw === 'floor_desc' || raw === 'desc' || raw === 'high_to_low') {
            return 'floor_desc';
        }

        if (raw === 'floor_asc' || raw === 'asc' || raw === 'low_to_high') {
            return 'floor_asc';
        }

        return '';
    };

    const resolvedFallback = normalizeValue(fallback) || DEFAULT_SUMMARY_HISTORY_DISPLAY_ORDER;
    return normalizeValue(value) || resolvedFallback;
}

export function normalizeWorldBookInsertionPosition(value, fallback = DEFAULT_WORLDBOOK_INSERTION_POSITION) {
    const validPositions = new Set([0, 1, 2, 3, 4, 5, 6]);

    const parsedFallback = Number.parseInt(fallback, 10);
    const resolvedFallback = validPositions.has(parsedFallback)
        ? parsedFallback
        : DEFAULT_WORLDBOOK_INSERTION_POSITION;

    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
        return resolvedFallback;
    }

    return validPositions.has(parsed)
        ? parsed
        : resolvedFallback;
}

export function normalizeWorldBookInsertionRole(value, fallback = DEFAULT_WORLDBOOK_INSERTION_ROLE) {
    const validRoles = new Set([0, 1, 2]);

    const parsedFallback = Number.parseInt(fallback, 10);
    const resolvedFallback = validRoles.has(parsedFallback)
        ? parsedFallback
        : DEFAULT_WORLDBOOK_INSERTION_ROLE;

    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
        return resolvedFallback;
    }

    return validRoles.has(parsed)
        ? parsed
        : resolvedFallback;
}

export function normalizeWorldBookInsertionDepth(value, fallback = DEFAULT_WORLDBOOK_INSERTION_DEPTH) {
    const parsedFallback = Number.parseInt(fallback, 10);
    const resolvedFallback = Number.isFinite(parsedFallback)
        ? Math.min(Math.max(parsedFallback, 0), MAX_WORLDBOOK_INSERTION_DEPTH)
        : DEFAULT_WORLDBOOK_INSERTION_DEPTH;

    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
        return resolvedFallback;
    }

    return Math.min(Math.max(parsed, 0), MAX_WORLDBOOK_INSERTION_DEPTH);
}

export function sanitizeSummaryFormat(format, fallback = DEFAULT_SUMMARY_FORMAT) {
    const source = typeof format === 'string' ? format : fallback;
    return source
        .replace(/{{\s*assistant_identity\s*}}/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export {
    DEFAULT_MEMORY_SETTINGS,
    DEFAULT_PAST_SUMMARIES_LIMIT,
    DEFAULT_SUMMARY_HISTORY_DISPLAY_ORDER,
    DEFAULT_SUMMARY_LANGUAGE,
    DEFAULT_SUMMARY_FORMAT,
    DEFAULT_SUMMARY_WORD_COUNT,
    SUPPORTED_SUMMARY_LANGUAGES,
    DEFAULT_WORLDBOOK_INSERTION_POSITION,
    DEFAULT_WORLDBOOK_INSERTION_ROLE,
};
