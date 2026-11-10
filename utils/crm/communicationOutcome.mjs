// Before structured call outcomes existed, the manual Call form stored only text.
// Recognize its failure labels first; other nonempty Call entries represent conversations.
const LEGACY_FAILURES = [
   ['wrong_number', '^(?:неправильний|невірний|помилковий)\\s+номер'],
   ['busy', '^(?:зайнято|зайнятий|лінія\\s+зайнята)(?:$|[\\s.,!;:—–-])'],
   ['no_answer', '^(?:недодзвін|недозвон|недозвін|недодзвон|н\\.?\\s*д\\.?|не\\s+(?:відповідає|відповів|відповіла|відповіли|бере\\s+слухавку|взяв\\s+слухавку|вдалося\\s+додзвонитися|додзвонилися|додзвонились|дозвонилися|дозвонились))(?:$|[\\s.,!;:—–-])'],
];

export function communicationCallOutcome(entry) {
   if (entry?.type !== 'call') return '';
   const explicit = entry.meta?.callCenter?.outcome;
   if (explicit) return explicit;
   const text = String(entry.text || '').trim();
   if (!text) return '';
   return LEGACY_FAILURES.find(([, pattern]) => new RegExp(pattern, 'i').test(text))?.[0] || 'reached';
}

export function communicationManagerName(entry) {
   const name = employee => employee && typeof employee === 'object'
      ? employee.fullName || [employee.surname, employee.name].filter(Boolean).join(' ') : '';
   return name(entry?.responsibleEmployee) || name(entry?.createdByEmployee) || entry?.meta?.callCenter?.actorName || '';
}

// History is already ordered by the time of the communication, across all managers.
export function mergeCommunicationHistory(item, history) {
   const call = history.find(entry => entry.type === 'call');
   if (!call || new Date(item.lastCallAt || 0) > new Date(call.happenedAt || 0)) return item;
   return { ...item, lastCallEmployeeName: communicationManagerName(call), lastCallAt: call.happenedAt || null, lastCallOutcome: communicationCallOutcome(call) };
}

export function communicationCallOutcomeExpression() {
   const explicit = { $ifNull: ['$meta.callCenter.outcome', ''] };
   const text = { $trim: { input: { $ifNull: ['$text', ''] } } };
   return { $cond: [{ $eq: ['$type', 'call'] }, { $cond: [
      { $ne: [explicit, ''] }, explicit,
      { $switch: { branches: LEGACY_FAILURES.map(([outcome, regex]) => ({ case: { $regexMatch: { input: text, regex, options: 'i' } }, then: outcome })), default: { $cond: [{ $ne: [text, ''] }, 'reached', ''] } } },
   ] }, ''] };
}

// Used before pagination and by the queue counter, with the same latest-call rule.
// Notes and messages never replace the last phone attempt; old queue-only records
// remain supported when they have no call history at all.
export function retryCallQueueStages(collectionName = 'communications') {
   return [
      { $lookup: {
         from: collectionName, localField: '_id', foreignField: 'entityId',
         pipeline: [
            { $match: { entityType: 'leadProperty', type: 'call' } },
            { $sort: { happenedAt: -1, createdAt: -1, _id: -1 } },
            { $limit: 1 },
            { $project: { outcome: communicationCallOutcomeExpression() } },
         ], as: 'latestQueueCall',
      } },
      { $match: {
         'callQueue.nextContactAt': null,
         $expr: { $in: [{ $ifNull: [{ $arrayElemAt: ['$latestQueueCall.outcome', 0] }, '$callQueue.lastOutcome'] }, ['no_answer', 'busy']] },
      } },
      { $unset: 'latestQueueCall' },
   ];
}
