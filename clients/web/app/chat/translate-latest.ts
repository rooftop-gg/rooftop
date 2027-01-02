import { TRANSLATE_BACKFILL_LIMIT } from '../../../../shared/translate'

/**
 * What a conversation translated as a whole still has to ask for, the latest first: among its last
 * `TRANSLATE_BACKFILL_LIMIT` messages with words to translate, those not `known` yet (done, or on their way).
 * The known ones count: looked at again after each answer, it would otherwise go back through the whole history,
 * and spend the reader's allowance on it.
 */
export function latestToTranslate<M>(list: readonly M[], hasWords: (one: M) => boolean, known: (one: M) => boolean): M[] {
  const asked: M[] = []
  let seen = 0
  for (let i = list.length - 1; i >= 0 && seen < TRANSLATE_BACKFILL_LIMIT; i -= 1) {
    const one = list[i]!
    if (!hasWords(one)) continue
    seen += 1
    if (!known(one)) asked.push(one)
  }
  return asked
}
