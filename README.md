# BB Steroid

Переносимая надстройка для BB. В этой папке хранятся исходники собственных плагинов, профиль настроек и библиотека промптов.

| Что | Где |
| --- | --- |
| Разбор файловых правок агентом GPT‑6.2 Sol | [plugins/task-changes](plugins/task-changes) |
| Комментарии и диктовка по выделенному тексту | [plugins/chat-comments](plugins/chat-comments) |
| Остатки лимитов Codex, Antigravity и Claude Code в боковой панели | [plugins/provider-rings](plugins/provider-rings) |
| Файлы сессии, сравнение и чат для объяснений | [plugins/session-files](plugins/session-files) |
| Автоматическая проверка зон ответственности и Git-история | [plugins/zones-review](plugins/zones-review) |
| Персональная лента GitLab, тикеты, МР, замечания и рабочие копии BB | [plugins/gitlab-activity](plugins/gitlab-activity) |
| Глобальная инженерная команда, делегирование и независимая приёмка | [plugins/engineering-team](plugins/engineering-team) |
| Тема, интерфейс, порядок провайдеров, настройки истории и служб ИИ | [profiles/personal.json](profiles/personal.json) |
| Версии дополнительных плагинов | [profiles/addons.json](profiles/addons.json) |
| Шаблоны для избранного BB | [prompts/](prompts/) |

## Установка

Нужны работающий BB с CLI, Node.js 22 или новее, npm и Git. Сборка проверена на BB 0.51.0 с SDK 0.6.216. Для автоматического разбора на целевой машине войдите в Codex и проверьте доступность модели GPT‑6.2 Sol. Для диктовки нужна настроенная служба распознавания речи BB.

На машине с нужным сервером BB выполните:

```sh
git clone https://github.com/f2re/bb_steroid.git
cd bb_steroid
node scripts/install.mjs --addons
```

Скопируйте репозиторий в постоянную папку. BB загружает собственные плагины из этой папки. Скрипт устанавливает зависимости, подключает плагины, применяет профиль и добавляет шаблоны в избранное. Если плагин уже установлен из другой локальной папки, BB переносит регистрацию, сохраняя его данные и настройки.

- Без `--addons` устанавливаются только собственные плагины. Сторонние плагины, которые уже есть, остаются на своей версии.
- `--plugins-only` устанавливает плагины без изменения профиля и избранного.
- `--dry-run` печатает команды для проверки перед запуском.
- Профиль применяет только перечисленные в нём параметры. Новые промпты добавляются, совпадающие тексты BB объединяет.
- Настройте вход в BB, провайдеров, MCP-серверы и доступ к машинам на целевой установке отдельно. Проверяйте, что ваши текущие настройки действительно нужно заменить профилем.

Чтобы обновить плагины из этой папки, выполните `git pull` и снова запустите установщик с нужными флагами.

## Как сохранять изменения

Место для исходников плагинов — `plugins/`. Переносимые настройки можно снять с работающего BB и проверить перед заменой профиля:

```sh
node scripts/capture-profile.mjs > profiles/captured.local.json
git diff --no-index profiles/personal.json profiles/captured.local.json
```

После проверки перенесите нужные значения в `profiles/personal.json`. Дополнения обновляйте в `profiles/addons.json`, указывая конкретный тег или коммит. Удачный промпт сохраните отдельным файлом в `prompts/` и добавьте название в `prompts/index.json`. Репозиторий публичный, поэтому перед отправкой проверяйте новые файлы на приватные данные. Учётные данные, история переписок, комментарии, базы BB и настройки конкретных устройств хранятся в самой установке.

## Проверка

```sh
npm --prefix plugins/task-changes ci --ignore-scripts
npm --prefix plugins/chat-comments ci --ignore-scripts
npm --prefix plugins/task-changes run check
npm --prefix plugins/chat-comments run check
npm --prefix plugins/task-changes test
bb plugin build plugins/task-changes
bb plugin build plugins/chat-comments
node scripts/install.mjs --addons --dry-run
```
