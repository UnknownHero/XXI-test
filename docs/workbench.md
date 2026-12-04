# Эксплуатация рабочего места клиник

Для запуска на своём компьютере используйте [быстрый старт](quickstart.md). Ни `./deploy`, ни доступ к размещённому стенду для этого не нужны. Ниже команды для трёх разных мест: **операторская машина**, **действующая VM** и **изолированная VM восстановления**. Перед изменениями проверьте `hostname`, `docker context show`, имя проекта и окно обслуживания.

## Выпуск на существующий стенд

[Скрипт `deploy`](../deploy) обновляет `https://xxi.unknownlab.io/`, а не устанавливает сервер с нуля. На операторской машине нужны Git, Bash, Node 24.16+, Docker с Buildx (сборка `linux/amd64`) и Compose v2, SSH/SFTP и настроенные ключи. По умолчанию `STAND_SSH=unknownlab` — SSH-вход на Proxmox с проверенным host key и правом `qm guest exec`; `STAND_VM=100` — VM с работающим guest agent; `STAND_UPLOAD_KEY=$HOME/.config/unknownlab/automation/keys/entry-upload` — ключ SFTP `ulab-upload` через этот узел. Не отключайте проверку ключа хоста. На Linux-госте уже должны быть непустой `/opt/xxi/compose.yaml`, Docker Compose, `ctr -n moby`, каталог приёма SFTP и права установки в `/opt/xxi`. Нужен настроенный внешний HTTPS-прокси с HTTP Basic, сохраняющий `Host`.

**До обновления** согласуйте простой, сохраните комплект данных и проверьте его восстановление по инструкции ниже. На операторской машине используйте отдельную доверенную чистую копию: сам `./deploy` выполняется из рабочего дерева. В Bash:

```sh
set -eu
changes=$(git status --porcelain --untracked-files=all)
test -z "$changes"
git rev-parse HEAD
./deploy
```

Поставляется только закоммиченный `HEAD` (`git archive`), не локальные правки. Это ревизия исходников, не гарантия одинакового образа: сборка использует локальные теги ревизии, а без кеша требует базовых образов и npm-зависимостей. Сохраните фактические ID образов (`docker inspect -f '{{.Image}}'` для каждого контейнера на VM). Скрипт готовит образы `application`, `agent`, `knowledge`, переносит недостающие данные образов и конфигурацию проекта `xxi` без сервиса `checks`. [Установщик гостя](../ops/stand/apply.sh) берёт блокировку, сверяет SHA-256, импортирует образы и делает `up --no-build --wait`. Не запускайте резервирование, ручное переключение и выпуск одновременно. Ревизия успешной активации записана в `/opt/xxi/releases/current`.

## Границы доступа и данных

| Сервис | Порт и назначение | Постоянные данные полной установки |
| --- | --- | --- |
| `web`, `worker` | Только web опубликован: `127.0.0.1:4173` → `3000/tcp`; у обработчика порта нет | Общий `xxi_tickets:/data`: `requests.sqlite`, заявки, переписка, история, попытки, поручения и настройки |
| `queue` | `queue:8765`, внутренние запросы с `QUEUE_KEY` | Том `xxi_destination:/data`, файл `queue.sqlite`: принятые задачи и режим очереди |
| `agent` | `agent:8787` — вызовы с `AGENT_KEY`; `8788` — управление через `/openai-device` на web | `xxi_pi-account:/run/pi-auth`, включая секреты аккаунта, если он подключён |
| `knowledge` | `knowledge:4191`, операции каталога с `KNOWLEDGE_KEY` | **Bind mount** `/opt/xxi/knowledge-files:/data/knowledge`: `INDEX.md`, карточки и редакции |

Это имена ресурсов релиза, не локального `clinic-desk` или `clinic-demo`. В локальном Compose адрес меняют `DESK_BIND` и `DESK_PORT`; релиз фиксирует loopback и `4173`. Не публикуйте внутренние порты. Адреса и парные ключи клиентов/сервисов задаёт [compose.yaml](../compose.yaml); это не API-ключи сотрудников. Выбор сотрудника без пароля не заменяет контроль доступа к сети. Полный режим — `AGENT_MODE=pi`, `PI_MODEL=gpt-6-luna`, `PI_THINKING=medium`. Для настоящего вызова нужен исходящий доступ к провайдеру. Имитатор включается явно, а не при аварии Pi.

## Как подключить Pi

На своём **полном** стенде откройте `/openai-device`. Если уже показано «Подключён», ничего менять не надо. Иначе выберите «Получить код», войдите на странице OpenAI и введите код устройства. Вернитесь в тот же браузер, дождитесь «Подключён». Истёкший код запросите заново. Не пересылайте код и не выводите содержимое `auth.json`. Аккаунт переживает пересоздание контейнера. Уже принятую заявку не регистрируйте повторно: обработчик продолжит разбор. При настоящем вызове описание и часть переписки передаются внешнему провайдеру; не вводите данные пациентов.

## Проверка после запуска или выпуска

На **действующей VM**, из Bash (функция `stand` используется и ниже):

```sh
stand() { docker compose -p xxi --project-directory /opt/xxi -f /opt/xxi/compose.yaml "$@"; }
stand ps
stand logs --tail=40 worker queue
stand logs --tail=40 web agent knowledge
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4173/
curl -fsS http://127.0.0.1:4173/openai-device/api/status
stand exec -T web node --input-type=module -e '
  for (const k of ["QUEUE_URL", "AGENT_URL", "KNOWLEDGE_URL"]) {
    const r = await fetch(new URL("/health", process.env[k]), {signal: AbortSignal.timeout(10000)});
    if (!r.ok || !(await r.json()).ok) throw Error(k + ": " + r.status);
    console.log(k, "OK");
  }'
```

Ожидайте `200` от web, состояние подключения от device API и три `OK` внутри сети. Снаружи `curl -sS -o /dev/null -w '%{http_code}\n' https://xxi.unknownlab.io/` **без пароля** должен дать `401`. Это проверка защиты прокси, не ошибка приложения. Выпуск проверяет доступность страницы входа Pi и наличие `state`, но не вызывает модель и не подтверждает подписку. У `worker` нет healthcheck: откройте известный номер у Елены и сравните историю попыток с «Доставкой». Для отчёта: `stand exec -T web ./node_modules/.bin/tsx scripts/inspect.ts`; для одной заявки добавьте её номер. Логи ротируются (обычно `local`, `3m` × `2`); сообщения, диагностические ответы и выгрузки не публикуйте.

| Симптом | Как различить причины | Действие оператора |
| --- | --- | --- |
| Сразу после обновления журнал, очередь или каталог выглядят пустыми | Сверьте VM, контекст, проект `xxi` и фактические mounts всех пяти контейнеров с таблицей выше. Новая пустая БД тоже может быть `healthy`. | Закройте доступ для новых записей. Не инициализируйте каталог и не удаляйте тома. Найдите прежние источники; если их нет, проверьте последний согласованный комплект на отдельной VM. |
| Квитанция есть, разбор не начинается | `worker` остановлен? У Елены в «Технической» агент на паузе? Что записано о последней попытке в истории заявки? | Устраните причину, `stand start worker` для остановленного контейнера или снимите паузу. Дайте истечь аренде; не правьте SQLite вручную. |
| Pi возвращает ошибку, долго нет рекомендации | Проверьте `/health`, затем `/openai-device` и диагностику вызова: живой процесс не равен готовому аккаунту; `429` означает занятость, возможны тайм-ауты провайдера | Восстановите сеть/вход; дождитесь повтора с задержкой. Если ИИ не ответил в зарегистрированной заявке, через минуту с момента отправки сообщения автор может передать её Елене для ручного решения. Время простоя входит в эту минуту. |
| Нет форм или не появляется предложенная карточка | В базовом режиме `KNOWLEDGE_URL` пуст намеренно. В полном проверьте health, ключ, логи `knowledge`, место и права на **тот же** `knowledge-files`, статус публикации у Елены | Верните каталог и доступ на запись; обработчик повторяет неподтверждённое предложение. Доступна общая форма; неопубликованная карточка не видна другим как проверенная. Не подменяйте каталог пустой папкой. |
| Служба назначена, в очереди нет задачи | «Доставка»: ожидает в клинике, у получателя пусто. Проверьте `worker`, health очереди, `503`/режим «Недоступен», при отказе доступа — совпадение ключей | Восстановите очередь (для остановленной — `stand start queue`); для имитации верните «Доступен». Отправится то же поручение, не новая заявка. |
| Получатель уже видит задачу, клиника ещё ждёт | Потерялось подтверждение. Сравните идентификатор поручения и число задач, а не только число попыток | Дождитесь повтора: одинаковая доставка не создаёт вторую задачу. При конфликте содержимого изучите историю обеих сторон; не переназначайте и не удаляйте запись. |

## Согласованная резервная копия (Linux, действующая VM)

Журнал клиник и очередь — **две** независимые SQLite-базы. Нельзя копировать открытый `*.sqlite` отдельно: свежие транзакции могут быть в `-wal`. Нужен один момент остановки для обеих баз, каталога и Pi. Зафиксируйте несколько известных номеров/состояний и заголовок опубликованной формы для последующей сверки. Закройте внешний доступ на время работ, исключите другие процессы записи и выкладки. Комплект содержит переписку, ключи и данные входа Pi: только доверенный оператор, закрытый зашифрованный носитель вне checkout, затем защищённая внешняя копия. Не отправляйте его в Git или отчёты.

Пример для штатного проекта `xxi` (Bash, права Docker, GNU tar; `/mnt/secure-backups` — **заранее подключённый** защищённый диск с достаточным местом). Запускайте блок как скрипт с определённой выше функцией `stand`. Для копии и ручного отката используйте одну и ту же подготовку ниже, каждый раз в отдельном Bash на VM. Нужны права на файл блокировки установщика. Держите дескриптор 8 открытым до завершения операции и проверок; затем выйдите из этого Bash. Не удаляйте lock-файл.

```sh
set -eu -o pipefail
umask 077
exec 8>/run/lock/xxi-web-release.lock
flock -w 120 8
stand ps -a
services=$(stand ps -a --services | sort)
test "$services" = "$(printf '%s\n' agent knowledge queue web worker | sort)"
for s in web worker queue agent knowledge; do
  id=$(stand ps -a -q "$s")
  state=$(docker inspect -f '{{.State.Status}}' "$id")
  test "$state" = running
  case $s in
    web|worker) want='volume xxi_tickets /data';;
    queue) want='volume xxi_destination /data';;
    agent) want='volume xxi_pi-account /run/pi-auth';;
    knowledge) want='bind /opt/xxi/knowledge-files /data/knowledge';;
  esac
  got=$(docker inspect -f '{{range .Mounts}}{{.Type}} {{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}} {{.Destination}}{{println}}{{end}}' "$id")
  [[ $got == "$want" ]] || { echo "Неожиданный mount: $s: $got" >&2; exit 1; }
done
```

**Копирование.** До остановки проверьте в `/openai-device`, был ли подключён Pi. В том же Bash укажите результат и сохраните конфигурацию с образами:

```sh
read -rp 'Pi подключён? (yes/no): ' pi
[[ $pi == yes || $pi == no ]]
mountpoint -q /mnt/secure-backups
B=$(mktemp -d /mnt/secure-backups/xxi.XXXXXXXX)
cp -p /opt/xxi/compose.yaml "$B/compose.yaml"
cp /opt/xxi/releases/current "$B/revision"
IMG=$(docker inspect -f '{{.Image}}' "$(stand ps -q web)")
# Сохранить также точные образы релиза для проверки на отдельной VM.
stand config --images | sort -u > "$B/images.list"
mapfile -t tags < "$B/images.list"
for tag in "${tags[@]}"; do
  actual=$(docker image inspect -f '{{.Id}}' "$tag")
  [[ $actual == "sha256:${tag##*:}" ]]
done
docker image save "${tags[@]}" | gzip > "$B/images.tar.gz"
stand stop web worker agent knowledge queue
running=$(stand ps --status running -q)
test -z "$running"
for pair in web:/data queue:/data agent:/run/pi-auth knowledge:/data/knowledge; do
  s=${pair%%:*}; dir=${pair#*:}; id=$(stand ps -a -q "$s")
  docker run --rm --pull=never --network none --user 0 --volumes-from "$id:ro" \
    --entrypoint tar "$IMG" -czpf - -C "$dir" . > "$B/$s.tgz"
done
```

**Опись для сверки.** Следующую функцию определите и здесь, и в Bash на VM восстановления. Она читает mounts без записи; в закрытый манифест попадают только контрольные суммы. Хеш нормализованного GNU tar учитывает имена, содержимое, права и числовых владельцев, но не время изменения. Отсутствие `auth.json` допустимо только для неподключённого Pi.

```sh
inventory() {
  local cmd=$1 s id
  for s in knowledge agent; do
    id=$("$cmd" ps -a -q "$s") || return 1
    docker run --rm --pull=never --network none --user 0 --volumes-from "$id:ro" \
      --entrypoint sh "$IMG" -ec '
        case "$1" in
          knowledge) cd /data/knowledge; test -s INDEX.md; set -- .;;
          agent) cd /run/pi-auth
            if test -f auth.json; then test -s auth.json; set -- auth.json
            else test "$2" = no; echo "agent: absent"; exit 0; fi;;
        esac
        tar --sort=name --format=gnu --numeric-owner --mtime=@0 -cf - "$@"
      ' sh "$s" "$pi" | sha256sum || return 1
  done
}
```

Завершите копию **до** возобновления записи:

```sh
printf '%s\n' "$pi" > "$B/pi-connected"
inventory stand > "$B/mounts.sha256"
(cd "$B" && sha256sum compose.yaml revision images.* *.tgz pi-connected mounts.sha256 > SHA256SUMS && sha256sum -c SHA256SUMS)
stand start --wait --wait-timeout 90 queue knowledge agent worker web
stand ps
```

Архивируются каталоги целиком, в том числе оставшиеся `-wal` и `-shm`, скрытые файлы, права и владельцы. Не удаляйте боковые файлы и не делайте checkpoint вручную. Ошибка после `stop` оставляет простой: не используйте неполный комплект, проверьте место и состояние, если Bash завершился — снова возьмите блокировку и сверьте проект и mounts остановленных контейнеров. Возобновите **существующие** контейнеры `stand start --wait`, повторите проверки доступности. `down -v` не используется ни для остановки, ни для восстановления.

## Проверка восстановления: только изолированный проект

**Не выполняйте на рабочем Docker-хосте.** Нужна отдельная доверенная Linux/amd64 VM с пустым локальным Docker, Compose v2, Python 3 и без выхода к провайдеру или службам клиник. Перенесите туда защищённый комплект, задайте `B` равным его абсолютному пути. Простой `-p` поверх релизного файла недостаточен: в нём могут быть явные имена томов/сетей и bind каталога. Ниже у копии свои ресурсы, свой каталог и порт `127.0.0.1:14173`; `worker` и `agent` **не запускаются**, чтобы не повторить доставку и вызовы с сохранёнными учётными данными.

```sh
set -eu -o pipefail
umask 077
: "${B:?Укажите путь к проверенной копии на отдельной VM}"
(cd "$B" && sha256sum -c SHA256SUMS)
gzip -dc "$B/images.tar.gz" | docker image load
R=$(mktemp -d); cd "$R"; mkdir knowledge-files
P=xxi-restore-$(basename "$R" | tr -cd 'a-z0-9')
# Релизный deploy пишет JSON (допустимый YAML). У исходной копии ничего не меняем.
python3 - "$B/compose.yaml" "$P" <<'PY'
import json, os, sys
c = json.load(open(sys.argv[1])); c['name'] = sys.argv[2]
c['volumes'] = {k: {} for k in ('tickets', 'destination', 'pi-account')}
c['networks'] = {'default': {'internal': True}}
s = c['services']; s['web']['ports'] = ['127.0.0.1:14173:3000']
s['knowledge']['volumes'] = [os.path.abspath('knowledge-files') + ':/data/knowledge']
json.dump(c, open('compose.json', 'w'))
PY
restore() { docker compose -p "$P" -f "$R/compose.json" "$@"; }
restore config --quiet
for v in tickets destination pi-account; do
  if docker volume inspect "${P}_$v" >/dev/null 2>&1; then echo 'Том уже существует' >&2; exit 1; fi
done
restore create --no-build web worker agent queue knowledge
IMG=$(docker inspect -f '{{.Image}}' "$(restore ps -a -q web)")
for pair in web:/data queue:/data agent:/run/pi-auth knowledge:/data/knowledge; do
  s=${pair%%:*}; dir=${pair#*:}; id=$(restore ps -a -q "$s")
  docker run -i --rm --network none --user 0 --volumes-from "$id" --entrypoint tar \
    "$IMG" -xzpf - -C "$dir" < "$B/$s.tgz"
done
# Используйте функцию inventory из раздела копирования до первого запуска.
pi=$(<"$B/pi-connected")
inventory restore > "$R/restored.sha256"
cmp "$B/mounts.sha256" "$R/restored.sha256"
# Открываем уже восстановленные файлы, а не исходные тома. Ожидается ok у обеих БД.
for pair in web:requests queue:queue; do
  id=$(restore ps -a -q "${pair%%:*}")
  docker run --rm --network none --volumes-from "$id" --entrypoint node "$IMG" -e '
    const {DatabaseSync} = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], {readOnly:true});
    const rows = db.prepare("PRAGMA integrity_check").all();
    console.log(rows); if (rows.length !== 1 || rows[0].integrity_check !== "ok") process.exit(1)' "/data/${pair#*:}.sqlite"
done
restore up -d --no-deps --no-build --wait --wait-timeout 90 queue knowledge web
restore ps -a
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:14173/
```

К HTTP-проверке переходите только после успешного `--wait`; `worker` и `agent` должны остаться в состоянии `created`. У Елены откройте известную квитанцию и историю, в «Доставке» сверьте задачи получателя, в «Базе знаний» — форму, поля и статус публикации с записанными до копирования. Чистая новая база тоже проходит `integrity_check`: без предметной сверки восстановление не подтверждено. Не проверяйте секрет Pi реальным входом или выводом токена. По окончании `restore stop`; храните или утилизируйте всю изолированную VM как носитель секретов. Рабочие тома остаются нетронутыми.

## Если выпуск нужно откатить

При сбое **после замены** Compose в гостевой фазе установщик пытается вернуть предыдущий файл и поднять прежние образы. Ошибка внешней HTTPS-проверки наступает уже после активации: сначала проверьте loopback и прокси, автоматического отката на этом шаге нет. После успешной замены `/opt/xxi/releases/previous-compose.yaml` содержит предыдущую конфигурацию. Не считайте её резервной копией баз. Например, миграция 005 добавила запрошенный отдел, а 006 добавляет адреса сообщений при первом открытии журнала. После обновления до v6 приложение с поддержкой только v5 уже не откроет журнал, даже если новых сообщений ещё нет. Для такого выпуска заранее проверьте восстановление полного комплекта, не понижайте `user_version` вручную.

Только если установлена совместимость прежней версии с **текущими** данными и проверены теги образов, в окно обслуживания на VM можно вернуть конфигурацию из комплекта нужной ревизии (`B` — его каталог). Сначала выполните общую подготовку из раздела копирования (`stand`, `set -eu -o pipefail`, `flock`, проверка состояния и mounts). Не отпускайте блокировку между проверкой и переключением:

```sh
set -eu
(cd "$B" && sha256sum -c SHA256SUMS)
target() { docker compose -p xxi --project-directory /opt/xxi -f "$B/compose.yaml" "$@"; }
tags=$(target config --images | sort -u)
test "$tags" = "$(<"$B/images.list")"
while read -r tag; do
  [[ $tag =~ ^xxi-stand/(application|knowledge|agent):[0-9a-f]{64}$ ]]
  actual=$(docker image inspect -f '{{.Id}}' "$tag")
  [[ $actual == "sha256:${tag##*:}" ]]
done < "$B/images.list"
umask 077
save=$(mktemp /opt/xxi/releases/before-rollback.XXXXXXXX)
cp -p /opt/xxi/compose.yaml "$save"
printf 'Сохранена текущая конфигурация: %s\n' "$save"
stand stop
install -m 600 "$B/compose.yaml" /opt/xxi/rollback.tmp
mv -f /opt/xxi/rollback.tmp /opt/xxi/compose.yaml
if stand up -d --no-build --wait --wait-timeout 60; then
  echo 'Сервисы готовы. Проверьте приложение и прокси.'
else
  stand stop
  echo 'Откат не прошёл. Не меняйте releases/current; блокировка ещё удерживается.' >&2
fi
```

Только после успешного старта и внутренних и внешних проверок выше обновите отметку под блокировкой: `install -m 600 "$B/revision" /opt/xxi/releases/current`. При отказе оставьте доступ закрытым; если данные совместимы, верните сохранённый `$save` через временный файл тем же способом и повторите `stand up -d --no-build --wait`. **Откат образа не откатывает миграции.** Если совместимость неизвестна или потеряны данные, сохраните текущее состояние отдельно. Восстановите целиком комплект на изолированной VM, сверьте заявки и согласуйте потерю изменений после даты копии; переключение пользователей на проверенную замену выполняйте только после отключения старых писателей. Не распаковывайте старый журнал поверх действующей очереди.

## Как повторить истории про агента

На [локальном стеке Node с каталогом](quickstart.md) используйте вымышленные заявки. Для проверки паузы Елена выключает «Агент Pi», Анна выбирает «Новая заявка» в левом меню, описывает в чате проблему с принтером и отправляет заявку. Номер регистрации указан в квитанции. После включения агента работа продолжается; для ручного пути Анна, не получив ответа ИИ в течение минуты с отправки сообщения, выбирает «Передать диспетчеру», Елена назначает ИТ. Павел принимает и завершает одну задачу.

Для уточнений Анна начинает новую заявку в чате с сообщения «Нужны новые ножницы», отвечает `Количество — 3`, затем на следующий вопрос — двумя строками `Вид или характеристики — канцелярские` и `К какой дате нужны — 2030-10-25`. Илья из эксплуатации закрывает заказ. Елена отдельно проверяет карточку «На проверке» и публикует форму. Ирина из Детской может оформить следующий заказ со своими ответами и отдельным номером. В полном режиме название, вопросы и поля предлагает модель, а не правила имитатора.

[Обзор продукта](../README.md) · [Сценарии](scenarios.md) · [Очередь и повторы](queue.md) · [Обработка агентом](agent-workflow.md) · [Каталог](knowledge.md) · [Оценка](evaluation.md) · [Интеграционный API](integration-api.md).
