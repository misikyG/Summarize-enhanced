/**
 * 記憶庫（Memory Bank）共用列舉與正規化工具。
 * 記憶條目本身已與「過往總結」合併，實際資料與正規化邏輯位於 MemoryUI.js（summaryHistory）。
 * 這裡只保留：條目模式列舉、注入位置列舉，以及整個記憶庫共用的注入設定（位置/深度/角色/前綴/關鍵字掃描深度）。
 */

export const INDEPENDENT_MEMORY_MODE = {
    CONSTANT: 'constant',
    KEYWORD: 'keyword',
    VECTOR: 'vector',
};

export const INDEPENDENT_MEMORY_POSITION = {
    BEFORE_MAIN: 'before_main',
    AFTER_MAIN: 'after_main',
    DEPTH: 'depth',
    MACRO: 'macro',
};

export const INDEPENDENT_MEMORY_ROLE = {
    SYSTEM: 0,
    USER: 1,
    ASSISTANT: 2,
};

// 記憶庫彈窗「視覺排序」依據：更新時間 / 順序數字（純顯示用，不影響提示詞注入順位，全域共用）
export const MEMORY_BANK_SORT_FIELD = {
    TIME: 'time',
    ORDER: 'order',
};

export const MEMORY_BANK_SORT_DIRECTION = {
    ASC: 'asc',
    DESC: 'desc',
};

const DEFAULT_DEPTH = 4;
const MAX_DEPTH = 1000;
const PREFIX_MAX_LENGTH = 2000;
const COMPRESS_PROMPT_MAX_LENGTH = 20000;

export const DEFAULT_COMPRESS_PROMPT = `Your task is to merge and compress the following story summaries into one concise summary.

# Basic Rules:
- Use {{language}}
- Keep all key events, turning points, relationships and character names (retain their original form)
- Remove repeated or redundant information and keep the chronological order
- No asterisks (*), bold text, or curly braces
- Enclose all content in brackets [].

# Template:
[content...]`;

const VALID_MODES = new Set(Object.values(INDEPENDENT_MEMORY_MODE));
const VALID_POSITIONS = new Set(Object.values(INDEPENDENT_MEMORY_POSITION));
const VALID_ROLES = new Set(Object.values(INDEPENDENT_MEMORY_ROLE));
const VALID_SORT_FIELDS = new Set(Object.values(MEMORY_BANK_SORT_FIELD));
const VALID_SORT_DIRECTIONS = new Set(Object.values(MEMORY_BANK_SORT_DIRECTION));

function cloneValue(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

const DEFAULT_INDEPENDENT_MEMORY_SETTINGS = {
    enabled: false,
    position: INDEPENDENT_MEMORY_POSITION.AFTER_MAIN,
    depth: DEFAULT_DEPTH,
    role: INDEPENDENT_MEMORY_ROLE.SYSTEM,
    prefix: '',
    compressPrompt: DEFAULT_COMPRESS_PROMPT,
    createPrimaryKeyword: false,
    primaryKeyword: '',
    entryState: INDEPENDENT_MEMORY_MODE.CONSTANT,
    // 記憶庫彈窗仅顯示最新 N 則（純顯示節省版面用，null 表示全部列出），全域儲存
    listDisplayLimit: null,
    // 記憶庫彈窗「視覺排序」依據與各自方向（純顯示用，全域共用，跨聊天通用；手動拖曳排序優先於此設定）
    displaySortField: MEMORY_BANK_SORT_FIELD.TIME,
    displaySortTimeDirection: MEMORY_BANK_SORT_DIRECTION.ASC,
    displaySortOrderDirection: MEMORY_BANK_SORT_DIRECTION.ASC,
};

export function createDefaultIndependentMemorySettings() {
    return cloneValue(DEFAULT_INDEPENDENT_MEMORY_SETTINGS);
}

export function normalizeIndependentMemoryMode(value, fallback = INDEPENDENT_MEMORY_MODE.CONSTANT) {
    const normalized = String(value || '').trim().toLowerCase();
    return VALID_MODES.has(normalized) ? normalized : fallback;
}

export function normalizeIndependentMemoryPosition(value, fallback = INDEPENDENT_MEMORY_POSITION.AFTER_MAIN) {
    const normalized = String(value || '').trim().toLowerCase();
    return VALID_POSITIONS.has(normalized) ? normalized : fallback;
}

export function normalizeIndependentMemoryRole(value, fallback = INDEPENDENT_MEMORY_ROLE.SYSTEM) {
    const parsed = Number.parseInt(value, 10);
    return VALID_ROLES.has(parsed) ? parsed : fallback;
}

export function normalizeIndependentMemoryDepth(value, fallback = DEFAULT_DEPTH) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.min(Math.max(parsed, 0), MAX_DEPTH);
}

export function normalizeIndependentMemoryPrefix(value = '') {
    return String(value || '').slice(0, PREFIX_MAX_LENGTH);
}

export function normalizeCompressPrompt(value, fallback = DEFAULT_COMPRESS_PROMPT) {
    const text = String(value ?? '');
    return text.trim() ? text.slice(0, COMPRESS_PROMPT_MAX_LENGTH) : fallback;
}

export function normalizeMemoryBankListDisplayLimit(value) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 100000) : null;
}

export function normalizeMemoryBankSortField(value, fallback = MEMORY_BANK_SORT_FIELD.TIME) {
    const normalized = String(value || '').trim().toLowerCase();
    return VALID_SORT_FIELDS.has(normalized) ? normalized : fallback;
}

export function normalizeMemoryBankSortDirection(value, fallback = MEMORY_BANK_SORT_DIRECTION.ASC) {
    const normalized = String(value || '').trim().toLowerCase();
    return VALID_SORT_DIRECTIONS.has(normalized) ? normalized : fallback;
}

export function parseKeywordsInput(text = '') {
    return String(text || '')
        .split(/[,\n、，]/)
        .map(item => item.trim())
        .filter(Boolean)
        .filter((item, index, arr) => arr.indexOf(item) === index);
}

export function formatKeywordsForInput(keywords = []) {
    return Array.isArray(keywords) ? keywords.join(', ') : '';
}

export function normalizeIndependentMemorySettings(settings = {}) {
    const defaults = createDefaultIndependentMemorySettings();
    const source = settings && typeof settings === 'object' ? settings : {};
    // 相容舊版欄位名稱（總結後納入記憶庫 -> 啟用記憶庫注入）
    const legacyEnabled = source.enabled !== undefined ? source.enabled : source.autoAddOnSummarize;

    return {
        enabled: !!legacyEnabled,
        position: normalizeIndependentMemoryPosition(source.position, defaults.position),
        depth: normalizeIndependentMemoryDepth(source.depth, defaults.depth),
        role: normalizeIndependentMemoryRole(source.role, defaults.role),
        prefix: normalizeIndependentMemoryPrefix(source.prefix),
        compressPrompt: normalizeCompressPrompt(source.compressPrompt, defaults.compressPrompt),
        createPrimaryKeyword: !!source.createPrimaryKeyword,
        primaryKeyword: String(source.primaryKeyword || '').trim(),
        entryState: normalizeIndependentMemoryMode(source.entryState, defaults.entryState),
        listDisplayLimit: normalizeMemoryBankListDisplayLimit(source.listDisplayLimit),
        displaySortField: normalizeMemoryBankSortField(source.displaySortField, defaults.displaySortField),
        displaySortTimeDirection: normalizeMemoryBankSortDirection(source.displaySortTimeDirection, defaults.displaySortTimeDirection),
        displaySortOrderDirection: normalizeMemoryBankSortDirection(source.displaySortOrderDirection, defaults.displaySortOrderDirection),
    };
}

export {
    DEFAULT_DEPTH as DEFAULT_INDEPENDENT_MEMORY_DEPTH,
    MAX_DEPTH as MAX_INDEPENDENT_MEMORY_DEPTH,
};
