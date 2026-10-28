import { splitAnswer } from '../lib/answer'
import { DecodeText } from './Hud'

/**
 * One of his answers on screen: the spoken summary, and below it the written
 * diagnostic answer when there is one, under a rule that says it was not read
 * out. Both halves are always shown in full, whatever Voice Response is set to.
 */
export function AnswerText({ text, decode = true }: { text: string; decode?: boolean }) {
  const { summary, detail } = splitAnswer(text)
  const show = (t: string) => (decode ? <DecodeText text={t} /> : t)
  return (
    <>
      {summary && show(summary)}
      {detail && (
        <div className="ax-detail">
          <div className="ax-detail-head">Full diagnostic answer · written, not spoken</div>
          {show(detail)}
        </div>
      )}
    </>
  )
}
