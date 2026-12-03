import { matchingCard } from '../../typed-turn.ts'
import type { KnowledgeContext } from '../../knowledge-client.ts'
import type { Message, ChatReply } from '../../domain/conversation.ts'

// Локальный имитатор диалога. Ответы сотрудника сохраняются дословно.
// Администратор может передать неполное описание диспетчеру для уточнения.
const greeting =
  /^(?:(?:здравствуйте|привет|доброе утро|добрый (?:день|вечер)|спасибо|ок(?:ей)?|да|нет|понятно)[!.,\s]*)+$/iu
const handoff =
  /подробностей нет|нет (?:больше )?(?:подробностей|деталей)|без (?:подробностей|уточнений)|не (?:знаю|могу (?:уточнить|сказать))|переда(?:й|йте|ть) диспетчеру/iu
const symptom =
  /не\s+(?:работа|печата|включа|открыва|запуска|загружа|доступ|вход|заход|вид|подключ|хвата|горит|пуска|ид[её]т)|ошибк|сбо[йи]|завис|отказ|отключ|нет (?:связи|доступа|интернета|сети|воды|света|бумаги|тонера)|слом|протеч|протека|теч[её]т|капает|тресну|мерца|заклини|погас|перегор|закончил|закончила|закончились|переста/iu
const place =
  /регистратур|ресепш|стойк|кабинет|каб\.?\s*\d|подсобк|склад|коридор|этаж|филиал|сануз|туалет|гардероб|при[её]мн|операционн|процедурн|холл|зал[аеу]?(?:$|[\s,.])|рабоч(?:ем|ее|его) мест/iu

function draftReply(messages: Message[], latest: string, currentDraft: string | null) {
  const details = messages
    .filter((m) => m.role === 'user' && !greeting.test(m.text))
    .map((m) => m.text)
  const combined = details.join('\n')
  // Синтетический ответ тестового провайдера при переполнении предлагает
  // сотруднику проверить последнюю формулировку в черновике.
  const description = combined.length <= 4000 ? combined : details.at(-1)!
  if (greeting.test(latest) && currentDraft) {
    return {
      title:
        details
          .filter((text) => !handoff.test(text))
          .join(' · ')
          .slice(0, 72) || 'Новая заявка',
      draft: currentDraft,
      reply: 'Текст заявки готов. Подтвердите его кнопкой или добавьте подробности.',
    }
  }
  let question: string | null = null
  if (
    !description ||
    (details.length === 1 &&
      handoff.test(description) &&
      !symptom.test(description) &&
      !place.test(description))
  ) {
    question =
      'Кратко опишите, с чем нужна помощь. Даже неполное описание можно передать диспетчеру.'
  } else if (!handoff.test(description) && !currentDraft) {
    if (!symptom.test(description) && details.length === 1) {
      question =
        'Что именно произошло? Укажите оборудование или систему и что вы наблюдаете. Если подробностей нет, так и напишите.'
    } else if (!place.test(description) && details.length === 1) {
      question =
        'Где это произошло? Укажите кабинет, зону клиники или рабочее место. Если место неизвестно, так и напишите.'
    }
  }
  return {
    title:
      details
        .filter((text) => !handoff.test(text))
        .join(' · ')
        .slice(0, 72) || 'Новая заявка',
    draft: question ? null : description,
    reply:
      question ??
      'Я собрал ваше описание. Проверьте текст заявки. Можно дополнить его сообщением или подтвердить создание.',
  }
}


// Only the explicit fixture uses this deterministic matcher. Production Pi selects
// from the live verified catalogue and can change or drop the previous selection.
export function fixtureForm(knowledge: KnowledgeContext, messages: Message[], latest: string, previous: string | null): ChatReply {
  const normal = (x:string)=>x.toLocaleLowerCase('ru').replace(/ё/gu,'е')
  const last = normal(latest)
  const named = matchingCard(knowledge.cards, latest)
  let card = named ?? knowledge.cards.find(card=>card.id===knowledge.selectedId)
  if (!named && /не (?:шприц|это)|другая заявка|ошибочн|вместо|на самом деле/iu.test(latest)) card=undefined
  if (!card) return draftReply(messages,latest,previous)
  const parts=messages.filter(m=>m.role==='user').map(m=>m.text)
  const text=normal(parts.join('\n'))
  const missingFields = card.fields.filter(f=>{
    if (text.split('\n').some(line=>line.startsWith(normal(f)) && /^\s*[:—–-]\s*\S/u.test(line.slice(normal(f).length)))) return false
    if (card.id!=='syringes') return true
    if (f==='К какой дате нужны') return !/(сегодня|завтра|послезавтра|\d{1,2}[./]\d{1,2}|к (?:понедельнику|вторнику|среде|четвергу|пятнице|субботе|воскресенью)|\d{1,2}\s+(?:январ|феврал|март|апрел|мая|июн|июл|август|сентябр|октябр|ноябр|декабр))/u.test(text)
    if (f==='Вид шприцев') return !/(\d+(?:[,.]\d+)?\s*мл|инсулинов|трехкомпонент|двухкомпонент)/u.test(text)
    if (f==='Количество') return !/\d+\s*(?:шт|шприц|упаков)/u.test(text)
    return true
  })
  return {title:card.title,reply:missingFields.length?'Уточните необходимые сведения: '+missingFields.join(', ')+'.':'Все сведения получены. Проверьте текст заявки.',
    draft:missingFields.length?null:parts.join('\n').slice(-4000),template:{id:card.id,title:card.title,description:card.description,status:'verified',fields:card.fields,fieldSpecs:card.fieldSpecs,missingFields}}
}
