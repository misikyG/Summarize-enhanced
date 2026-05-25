import { substituteParams } from '../../../../../../script.js';

/**
 * 根據設定過濾聊天消息，供總結流程使用。
 */
export function getMessages(chat, options = {}) {
    if (!Array.isArray(chat)) {
        return [];
    }

    const {
        includeHidden = false,
        types = { user: true, assistant: true },
        range = null,
        newRanges = null,
    } = options;

    const output = [];

    if (Array.isArray(newRanges) && newRanges.length > 0) {
        for (const currentRange of newRanges) {
            appendRangeMessages(chat, output, currentRange, includeHidden, types);
        }
        return output;
    }

    appendRangeMessages(chat, output, range, includeHidden, types);
    return output;
}

function appendRangeMessages(chat, output, range, includeHidden, types) {
    const start = Number.isInteger(range?.start) ? Math.max(0, range.start) : 0;
    const endInclusive = Number.isInteger(range?.end) ? range.end : -1;
    const endExclusive = endInclusive === -1 ? chat.length : Math.min(chat.length, endInclusive + 1);

    for (let index = start; index < endExclusive; index++) {
        const message = chat[index];
        if (!message) {
            continue;
        }

        if (message.is_system === true && !includeHidden) {
            continue;
        }

        if (message.is_user === true && !types.user) {
            continue;
        }

        if (message.is_user !== true && !types.assistant) {
            continue;
        }

        output.push({
            text: substituteParams(message.mes || ''),
            mes: message.mes || '',
            index,
            is_user: message.is_user === true,
            is_system: message.is_system === true,
            name: message.name || '',
        });
    }
}
