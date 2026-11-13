/**
 * 記憶條目與聊天樓層的綁定、壓縮總結相關純函式（不依賴 DOM / ST 執行環境，方便獨立測試）。
 */

export const COMPRESS_CONTENT_MACRO_KEY = 'compress_content';

function hasValidRange(item) {
    return Number.isInteger(item?.floorRange?.start) && Number.isInteger(item?.floorRange?.end);
}

function compareByOrder(a, b) {
    const aOrder = Number.isFinite(a?.order) ? a.order : 100;
    const bOrder = Number.isFinite(b?.order) ? b.order : 100;
    if (aOrder !== bOrder) {
        return aOrder - bOrder;
    }
    return (a?.createdAt || 0) - (b?.createdAt || 0);
}

/** 依 Order 由小到大排序（同值以建立時間為次序），不改動原陣列。 */
export function sortItemsByOrder(items = []) {
    return items.slice().sort(compareByOrder);
}

/** 合併多個條目的樓層範圍為 min(start)–max(end)；全部沒有樓層時回傳 null。 */
export function mergeFloorRanges(items = []) {
    let start = Infinity;
    let end = -Infinity;

    for (const item of items) {
        if (!hasValidRange(item)) {
            continue;
        }
        start = Math.min(start, item.floorRange.start);
        end = Math.max(end, item.floorRange.end);
    }

    return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}

/** 壓縮總結要送出的內容：只取條目文字（不含樓層、標題），依 Order 由小到大並以空行串接。 */
export function buildCompressContent(items = []) {
    return sortItemsByOrder(items)
        .map(item => String(item?.text || '').trim())
        .filter(Boolean)
        .join('\n\n');
}

/**
 * 將渲染後的壓縮提示詞與內容組合：提示詞含內容佔位符時就地取代，否則內容附加在提示詞之後。
 */
export function composeCompressPrompt(renderedPrompt, content, placeholder) {
    const prompt = String(renderedPrompt ?? '');
    if (placeholder && prompt.includes(placeholder)) {
        return prompt.split(placeholder).join(content).trim();
    }
    return `${prompt.trim()}\n\n${content}`.trim();
}

/**
 * 樓層綁定：條目的樓層範圍結束樓層已不存在於目前聊天（end >= chatLength）時視為失效。
 * 沒有樓層範圍的條目（例如手動新增）不受影響。
 */
export function isFloorBindingValid(item, chatLength) {
    if (!hasValidRange(item)) {
        return true;
    }
    return item.floorRange.end < chatLength;
}

/**
 * 分支聊天繼承父聊天的條目後，移除綁定樓層已不存在的條目；
 * 保留下來的條目清空 vectorHash（分支使用新的向量集合，需於聊天時重新嵌入）。
 */
export function pruneItemsForBranch(items = [], chatLength = 0) {
    const kept = [];
    let removed = 0;

    for (const item of items) {
        if (!isFloorBindingValid(item, chatLength)) {
            removed += 1;
            continue;
        }
        kept.push(item.vectorHash ? { ...item, vectorHash: null } : item);
    }

    return { kept, removed };
}
