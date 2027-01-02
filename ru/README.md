# CanvasTake

[English](../README.md)

[Сайт](https://grundyjs.ru/canvas-take/) · [npm](https://www.npmjs.com/package/@grundyjs/canvas-take) · [Ошибки и предложения](https://github.com/urffin/canvas-take/issues)

[`H.264`](../docs/offline-video-adapters.md) · [`OPFS`](../docs/external-video.md#write-a-file-in-browser-storage)

Независимая TypeScript-библиотека для записи видео с HTML canvas с необязательными
аудиодорожками и офлайн-экспорта последовательностей PNG, MP4 H.264/AAC, WebM VP8/Opus, GIF, APNG и анимированного WebP.
У каждого формата своя точка входа.
Без внешних runtime npm-зависимостей и без зависимости от AlgiViz. Только ESM,
с декларациями TypeScript. Код CanvasTake — MIT; опциональные адаптеры включают
[Mediabunny MPL-2.0](../docs/offline-video-adapters.md#distribution-and-sources),
[AAC WASM / FFmpeg LGPL](../docs/offline-aac.md#distribution-and-source) и
[UPNG/Pako MIT/Zlib](../docs/apng-export.md#custom-encoders). Пакет не запускает и не рисует вашу анимацию.

## Карты исходников и код зависимостей

С версии 0.15.1 карты исходников поставляются отдельно от npm-пакета.
Для отладки в [GitHub Releases](https://github.com/urffin/canvas-take/releases) выберите
версию установленного пакета и скачайте `canvas-take-<версия>-sourcemaps.tar.gz`.
Прямая ссылка есть в `dist/SOURCE-MAPS.md`. Архив содержит карты с исходным
кодом, включая изменения Mediabunny, и контрольные суммы SHA-256 для карт и
JavaScript. Распакуйте архив в корень пакета и подключите нужную карту вручную
в отладчике. При распространении адаптеров сохраните лицензии и ссылки на исходники.

## Импорт звука в PCM

[Импорт аудио](../docs/audio.md) преобразует WAV, MP3, M4A, Ogg или WebM
в моно или стерео для экспорта видео. В браузере используется Web Audio,
в Node.js нужен установленный FFmpeg. Поддержка кодеков зависит от декодера.

```js
import { importAudio } from '@grundyjs/canvas-take/audio';
const source = await importAudio(file, { sampleRate: 48000 });
```

Передайте результат в `audio.source`. Чтобы видео закончилось вместе со
звуком, задайте конец последнего кадра по `source.durationUs`.

## Микшер PCM

[`mixAudio`](../docs/audio.md#mix-pcm-tracks) сводит голос, фон и звуковые
эффекты с общей частотой дискретизации. Для сведения готового PCM достаточно
JavaScript. В этом примере голос вступает через полсекунды, фон повторяется
и плавно затихает за полсекунды после окончания речи.

```js
import { importAudio, mixAudio } from '@grundyjs/canvas-take/audio';
const voice = await importAudio(voiceFile);
const background = await importAudio(backgroundFile);
const source = mixAudio([
    { source: voice, startUs: 500_000 },
    { source: background, gain: 0.15, loop: true, fadeOutUs: 500_000 }
], { durationUs: voice.durationUs + 1_000_000 });
```

Передайте результат в `audio.source`. Если `source.clippedSamples` больше нуля,
уменьшите громкость дорожек и повторите сведение.

## Перенос озвучки из M4A

С версии 0.15.0 функция `importM4aAudio` из `@grundyjs/canvas-take/video/m4a` читает готовую
дорожку AAC-LC. Передайте результат в параметре `audioCopy` при экспорте
MP4 в память или во внешний файл. Звук сохраняется без перекодирования.
[Пример с подгонкой последнего кадра под длительность озвучки](../docs/m4a.md).

## Установка

```sh
npm install @grundyjs/canvas-take
```

## Сцены и маркеры

[Привяжите смену сцен к озвучке](../docs/scenes.md) и используйте один сценарий
для горизонтального и вертикального роликов. В этом примере демонстрация
начинается на реплике, а через 300 мс появляется стрелка. Длительность берём
из дорожки M4A, полученной через `importM4aAudio`.

```js
import { createSceneTimeline } from '@grundyjs/canvas-take/timeline';

const timeline = createSceneTimeline({
    fps: 30, durationUs: audioCopy.durationUs, minLastFrameUs: 1000,
    markers: [{ id: 'explain', timestampUs: 2_500_000 }],
    scenes: [
        { id: 'intro' },
        { id: 'demo', startMarker: 'explain', markers: [{ id: 'arrow', offsetUs: 300_000 }] }
    ]
});
const source = timeline.source(({ scene, progress, lastMarker }) => {
    draw(canvas, scene.id, progress, lastMarker?.id);
    return canvas;
});
```

Для перемотки используйте `timeline.sample(timestampUs)`, для экспорта —
`renderTimeline(source, target)`. [Пример с двумя ориентациями и разными концовками](../examples/scenes.html).

## Кадры PNG и общая шкала времени

С версии 0.13.0 одну функцию отрисовки можно использовать
для всех офлайн-форматов. [Руководство](../docs/png-sequence/README.md) и
[пример с предпросмотром](../examples/png.html) показывают работу с PNG.

```js
import { createPngSequence } from '@grundyjs/canvas-take/png';
import { renderTimeline } from '@grundyjs/canvas-take/timeline';

const scene = {
    fps: 30, frameCount: 60,
    render({ timestampUs }) {
        drawAt(canvas, timestampUs / 1e6);
        return canvas;
    },
};
for await (const { index, blob } of createPngSequence(scene)) {
    await save(index, blob); // Следующий кадр будет запрошен после записи.
}
// Ту же сцену можно передать экспортёру GIF, APNG, WebP, MP4 или WebM.
await renderTimeline(scene, { format: 'gif', exporter: gifExporter });
// Завершите экспорт и освободите ресурсы экспортёра обычным способом.
```

## Потоковый экспорт PNG в ZIP

С версии 0.14.0 доступен [потоковый экспорт в ZIP](../docs/png-zip/README.md).
Для сцены из предыдущего примера создайте новую последовательность и передайте
поток записи файла или отправки на сервер.

```js
import { writePngZip } from '@grundyjs/canvas-take/zip';

const frames = createPngSequence({ ...scene, signal });
const result = await writePngZip(frames, await fileHandle.createWritable(), {
    signal, expectedFrames: scene.frameCount, includeTimeline: true,
});
```

Каждый PNG записывается без изменений. Библиотека хранит текущий кадр,
небольшие буферы и служебные данные, объём которых растёт с числом кадров.
После успешной записи поток закрывается. При ошибке на сервере могут остаться
уже отправленные данные.

## Запись canvas

```js
import { createCanvasRecorder } from "@grundyjs/canvas-take";
const recorder = createCanvasRecorder(canvas, { fps: 30 });
await recorder.start();
// Run your animation, then:
const { blob, extension, mimeType, durationMs } = await recorder.stop();
const url = URL.createObjectURL(blob);
// Use url in a video player or download link. Revoke it when no longer needed.
recorder.dispose();
```

`start` завершается после события start от MediaRecorder. `stop` ждёт последних
событий dataavailable и stop; повторные вызовы возвращают тот же promise.
При ошибках ожидающие операции отклоняются, принадлежащие рекордеру дорожки
останавливаются, а накопленные фрагменты освобождаются. `dispose` отменяет незавершённую
запись и допускает повторные вызовы. Каждый экземпляр записывает один раз.
Пока start ожидает завершения, состояние остаётся idle; повторный start отклоняется.

Порядок автоматического выбора формата: WebM VP9, VP8, обычный WebM, MP4.
При записи со звуком варианты VP9 и VP8 включают Opus. Явно заданный неподдерживаемый
MIME вызывает ошибку без скрытой смены формата. Результат содержит фактический MIME
и соответствующее расширение. FPS и битрейт — целевые значения, а не гарантии.
`durationMs` измеряет активное время записи без пауз, а не длительность, прочитанную из файла.

Не меняйте размеры битовой карты canvas от start до stop. Масштабирование через CSS
допускается. Изменение размеров завершает запись ошибкой. Canvas должен оставаться
origin-clean. Захват экрана, покадровое кодирование видео и отправка
на сервер не поддерживаются. Фрагменты хранятся в памяти: ограничивайте длительность.
Если замедление фоновой вкладки недопустимо, вызывайте dispose при скрытии страницы.
Поддержка кодеков зависит от браузера и доступных ресурсов.

Для разработки выберите Node.js 22 (`nvm use`) и выполните `npm ci`.
Команда `npm run dev` соберёт библиотеку и запустит сервер примеров по адресу
`http://127.0.0.1:3012/canvas-take/examples/index.html`. Для сортировки вставками
и обхода графа в ширину нужен собранный AlgiViz в соседнем каталоге `algiviz`.
Чтобы открыть пример без AlgiViz, замените в адресе `index.html` на `png.html`.

На macOS, Linux и Windows с Node.js 22 или 24 запустите `npm test`
и `npm run test:package` прямо в каталоге проекта.
`npm pack` пересобирает ESM и декларации в `dist`. Перед упаковкой
`npm publish` запускает тесты.

См. [остановку MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/stop)
и [проверку формата](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder/isTypeSupported_static).
WebM от MediaRecorder может не содержать метаданные длительности: воспроизведение
работает, но плеер показывает неопределённую длительность. Для надёжной перемотки
или публикации отдельно перепакуйте контейнер. CanvasTake не переписывает его метаданные.

## Настройки и результат

| Настройка | Значение |
| --- | --- |
| `fps` | Обязательная положительная конечная целевая частота захвата |
| `videoBitsPerSecond` | Необязательный положительный конечный целевой битрейт кодировщика |
| `mimeType` | Необязательный явно заданный поддерживаемый MIME `video/webm` или `video/mp4`, включая кодеки |
| `audioTracks` | Необязательный список только для чтения из активных звуковых `MediaStreamTrack`; без него или с пустым списком запись идёт без звука |
| `maxDurationMs` | С 0.5.0: положительное безопасное целое, лимит активного времени в мс без пауз |

`stop()` возвращает `{ blob, mimeType, extension, durationMs, stopReason }` (поле `stopReason` доступно с 0.5.0). Используйте рекордер
в try/finally и вызывайте `dispose()`, даже если анимация завершилась ошибкой.
Освобождайте object URL, когда они больше не нужны.

## Пауза, продолжение и лимит времени (с версии 0.5.0)

```js
const recorder = createCanvasRecorder(canvas, { fps: 30, maxDurationMs: 30_000 });
try {
    await recorder.start();
    // В обработчиках UI: await recorder.pause(); await recorder.resume();
    const result = await recorder.finished;
    console.log(result.stopReason, result.durationMs);
} finally {
    recorder.dispose();
}
```

`pause()` и `resume()` завершаются после соответствующих событий MediaRecorder.
Состояния `recording` и `paused` меняются при этих событиях; внутренний MediaRecorder
может изменить состояние раньше. Повтор в уже достигнутом состоянии успешен,
повтор ожидающей операции возвращает тот же promise, а противоположная операция
до её завершения отклоняется. До завершения старта, во время остановки и после
завершения или dispose эти операции отклоняются. Остановка из паузы разрешена.
Остановка, ошибка и dispose отклоняют ожидающий pause/resume; обычная остановка
при этом возвращает финальное видео.

`finished` — стабильный promise с момента создания: он ждёт результата без команды
остановки, разрешается при ручном или автоматическом завершении и отклоняется при
ошибке или dispose. Повторные `stop()` возвращают тот же результат.
`stopReason` равен `manual` или `duration-limit`; сохраняется причина первого запроса остановки.

`maxDurationMs` проверяется до захвата и фиксируется при создании. Без него автоматической
остановки нет. Бюджет считается от события start до pause и от resume до следующей
паузы/остановки. Превышение вызывает обычную остановку с сохранением финального фрагмента.
Из-за задержек таймеров, событий и кодирования это не покадрово точный предел файла;
`durationMs` может оказаться больше лимита под нагрузкой.

Исходные аудиодорожки и анимация продолжают работать во время паузы: их временной
шкалой управляет приложение. Рекордер освобождает только принадлежащие ему дорожки
захвата и аудиоклоны, таймеры, обработчики и накопленные фрагменты. Размер canvas
должен оставаться постоянным и во время паузы.

`examples/video.html` демонстрирует выбор формата, звук, паузу, продолжение,
ручную/автоматическую остановку, превью и скачивание. Браузерные тесты записывают
и воспроизводят WebM и поддерживаемый MP4 H.264/AAC, проверяют звук, исключение пауз
и владение дорожками; неподдерживаемые кодеки явно пропускаются.

[Проверка синхронизации видео и звука](../docs/video-recording.md) использует шесть
вспышек/сигналов до и после двух пауз, независимое декодирование FFmpeg с временными
метками контейнера и контрольную копию с намеренно задержанным звуком.
FFmpeg используется только в инструментах разработки и не включается в библиотеку.

Первые видеокадры могут предшествовать событию start, особенно при запуске аудиодвижка.
Лимит активного времени не обрезает этот стартовый материал: длительность файла может
включать дополнительное время запуска и завершения кодировщика.

## Запись с озвучкой

Сведите звук в одну выходную дорожку Web Audio: несколько звуковых дорожек
поддерживает не каждый кодировщик. Декодируйте озвучку до начала записи.
Вызывайте код из обработчика действия пользователя, чтобы браузер мог возобновить
аудиоконтекст:

```js
async function recordNarration(canvas, narrationBytes) {
    const audio = new AudioContext();
    let recorder;
    let destination;
    try {
        await audio.resume();
        const buffer = await audio.decodeAudioData(narrationBytes);
        destination = audio.createMediaStreamDestination();
        const source = audio.createBufferSource();
        source.buffer = buffer;
        source.connect(destination);
        recorder = createCanvasRecorder(canvas, {
            fps: 30,
            mimeType: "video/mp4",
            audioTracks: destination.stream.getAudioTracks(),
        });
        const finished = new Promise(resolve => {
            source.addEventListener("ended", resolve, { once: true });
        });
        await recorder.start();
        source.start();
        // Run your canvas animation while the narration plays.
        await finished;
        return await recorder.stop();
    } finally {
        recorder?.dispose();
        destination?.stream.getTracks().forEach(track => track.stop());
        await audio.close();
    }
}
```

Для MP4 со звуком нужна поддержка кодировщика в браузере; явный запрос MP4
никогда не переключается на WebM. CanvasTake использует MediaRecorder напрямую
и не перекодирует результат. Воспроизведением звука и анимацией canvas управляет
приложение; они работают в реальном времени.

`video/mp4` выбирает контейнер, а не конкретные кодеки: браузер может записать
VP9/Opus в MP4. Если площадке нужны H.264/AAC, укажите MIME с кодеками, например
`video/mp4;codecs=avc1,mp4a.40.2`, и обработайте ошибку неподдерживаемого формата.

Для быстрой проверки в браузере после сборки запустите `node examples/server.cjs`
и откройте `http://127.0.0.1:3012/canvas-take/examples/audio.html`. Пример записывает
сгенерированный тон и движущийся canvas 1080×1920 с явно заданными H.264/AAC,
запрашивает остановку через две секунды, показывает результат и сохраняет его
как `canvastake-test.mp4` во временном каталоге сервера. Ранее проверенный результат
в локальном браузере: H.264 Constrained Baseline, прогрессивная развёртка 4:2:0,
стерео AAC-LC 48 кГц, 2,476 секунды и примерно 29,1 fps. Перекодирование и перепаковка
не использовались. Фактические длительность, частота кадров и поддержка кодеков
зависят от браузера и нагрузки во время выполнения.

Список аудиодорожек копируется при создании и повторно проверяется при start.
CanvasTake клонирует дорожки при start и при завершении, dispose или ошибке
останавливает только свои копии и дорожки захвата canvas. Исходными дорожками
и AudioContext владеет вызывающий код. Неожиданное завершение записываемой копии
вызывает ошибку записи. `stop()` исходной дорожки не останавливает её копию;
для завершения записи вызовите `recorder.stop()`. Окончание AudioBufferSource
также не завершает выходную дорожку.

## Контроллер офлайн-видео (с версии 0.5.0)

С версии 0.6.0 тот же контроллер поддерживает явный экспорт
**WebM VP8/Opus**. Упаковщик `createWebmMuxer` импортируется из `/video/webm`, нативный
аудиокодировщик `createWebCodecsAudioEncoder` — из `/video/opus`, VP8 — через `/video/webcodecs`.
Звук необязателен: 48 кГц, mono/stereo; CodecDelay и конечный DiscardPadding сохраняют
число сэмплов представления. Подробности — в [руководстве WebM](../docs/offline-webm.md).
Для этих точек входа используйте версию 0.6.0 или новее.
У нативных/raw-декодеров есть описанные [ограничения обрезки и округления конца](../docs/offline-webm.md#independent-verification); число сэмплов в контейнере учитывается явно.

`@grundyjs/canvas-take/video` содержит `createOfflineVideoExporter` и контракты
подключаемых видео-/аудиокодировщиков и упаковщика контейнера. Отдельные импорты
`/video/webcodecs` (`createWebCodecsVideoEncoder`), `/video/aac` (`createAacAudioEncoder`)
и `/video/mp4` (`createMp4Muxer`) создают реальный **MP4 H.264 Baseline / AAC-LC**.
Видео требует WebCodecs; AAC кодируется в отдельном Worker через встроенный
libavcodec WASM, включая браузеры без нативного AAC-кодировщика. Подготовленный PCM
необязателен. Файлы, задержка, обрезка и A/V проверяются независимым FFmpeg-декодером.

```js
import { createOfflineVideoExporter } from '@grundyjs/canvas-take/video';
// options содержит video.encoder/config, необязательное подготовленное аудио и muxer.
const exporter = await createOfflineVideoExporter(options);
try {
    drawFrame(0);
    await exporter.addFrame(canvas, { timestampUs: 0, durationUs: 33_333 });
    const result = await exporter.finish();
} finally {
    exporter.dispose();
}
```

Временная шкала непрерывна и начинается с нуля, единица времени — целая микросекунда.
Длительности кадров и позиции аудиосэмплов не зависят от скорости кодирования.
Контроллер копирует входные данные, ограничивает очереди, последовательно передаёт
пакеты упаковщику и освобождает свои адаптеры при успехе, ошибке и отмене.
Политика несовпадения длительности аудио задаётся явно: ошибка либо обрезка/тишина.
[Описание API и протокола](../docs/offline-video-api.md) включает владение ресурсами,
flush, отмену и лимиты. [Реальные адаптеры и точность временной шкалы](../docs/offline-video-adapters.md)
содержат рабочий пример API; [браузерный пример](../examples/offline-video.html) позволяет
экспортировать, отменить и скачать MP4. Упаковщик округляет абсолютные границы кадров
до шкалы 57 600 Гц: дробная частота и финальное удержание проверены без накопления
ошибки. [AAC: задержка и число сэмплов](../docs/offline-aac.md) описывает проверку
44,1/48 кГц, mono/stereo, priming и padding. Длительность представления MP4 исключает
AAC padding; при выводе полных AAC-кадров в сырой PCM нужно применять конечную границу контейнера.

## Офлайн-экспорт видео во внешний приёмник (с 0.9.0)

`createExternalVideoExporter` записывает MP4 или WebM по мере кодирования. Передайте ему
`createMp4Muxer({ output: 'external' })` или `createWebmMuxer({ output: 'external' })`
и приёмник. После успешной публикации `finish()` возвращает результат в `result.output.value`.
Для получения `Blob` используйте `createOfflineVideoExporter` и фабрику упаковщика без аргументов.

- В браузере `/video/browser` сохраняет файлы в приватное хранилище текущего сайта. Из него можно
  получить `File` и подготовить скачивание.
- В Node.js `/video/node` записывает в контролируемый локальный каталог. Кодировщики предоставляет приложение.
- Приложение может передать свой `ExternalVideoDestination` для записи по позициям во временное
  хранилище и публикации готового файла.

Пример для браузера, правила замены и восстановления файла и настройка AAC Worker в Next.js
описаны в [руководстве по внешнему экспорту](../docs/external-video.md).

## Покадровый экспорт GIF

Доступен с версии 0.3.0.

```js
import { createGifExporter } from '@grundyjs/canvas-take/gif';
import { createGifencEncoder } from '@grundyjs/canvas-take/gif/gifenc';

const controller = new AbortController();
const gif = createGifExporter({
    encoder: createGifencEncoder({ maxColors: 128, quality: 'high' }),
    repeat: 0,
    signal: controller.signal,
});
try {
    for (let time = 0; time < 6000; time += 50) {
        drawTimeline(time); // Your deterministic renderer draws into canvas.
        await gif.addFrame(canvas, 50);
    }
    drawTimeline(6000);
    await gif.addFrame(canvas, 2000); // Hold the final frame for two seconds.
    const blob = await gif.finish(); // image/gif; 8 seconds, 121 frames.
    // Download/preview blob; revoke any object URL when no longer needed.
} finally {
    gif.dispose();
}
```

`encoder` обязателен и передаётся приложением. Точка входа `/gif` не зависит от
кодека; `/gif/gifenc` — необязательный самостоятельный адаптер со встроенным
кодеком gifenc под MIT. Корневой импорт видео не загружает ни один GIF-модуль.
Адаптер можно заменить без изменения цикла экспорта.

| Настройка | Значение |
| --- | --- |
| `repeat` | По умолчанию `0`: бесконечно. `-1`: один просмотр. `1..65535`: дополнительные повторы после первого просмотра |
| `signal` | Необязательный AbortSignal; отмена отклоняет ожидающие операции и освобождает кодировщик |
| `background` | Тройка байтов RGB, по умолчанию `[255, 255, 255]`; прозрачность накладывается на непрозрачный фон |
| `maxColors` адаптера | Максимум цветов в палитре, целое `2..256`, по умолчанию `256` |
| `quality` адаптера | `high` (по умолчанию, RGB565) или `fast` (RGB444) |
| `dither` адаптера (с 0.10.0) | `none` (по умолчанию) или `bayer-4x4` (упорядоченный дизеринг) |
| `palette` адаптера (с 0.11.0) | Необязательная общая палитра по выборке кадров. По умолчанию палитра своя у каждого кадра |

Укажите `dither: 'bayer-4x4'` в `createGifencEncoder` или `createGifWorkerEncoder`, чтобы
сгладить переходы на градиентах при ограниченной палитре. Bayer может добавить заметный
узор и увеличить размер файла и время экспорта. Для Worker-режима Bayer нужны файлы
runtime и `gifenc.js` из одной сборки. Worker без поддержки Bayer отклонит запрос до
передачи первого кадра. Экспорт по умолчанию по-прежнему работает со старыми Worker-файлами.

Передайте `palette: { mode: 'sampled', source, accentColors }` в любой из
двух GIF-адаптеров, чтобы построить одну палитру для всего GIF. Укажите
`source.frameCount` и `source.readFrame(index, signal)`. Адаптер запрашивает
до четырёх кадров. Необязательные RGB-тройки в `accentColors` сохраняют
точные цвета после смешивания с фоном.
С версии 0.12.0 можно добавить `mapping: 'stable'` в объект `palette`.
Тогда неподвижные пиксели сохраняют цвет при движении в других частях
кадра. Точность передачи цвета и размер GIF могут измениться. Без этой
настройки сохраняется поведение 0.11.0.
[Пример и требования для Worker](../docs/gif-encoder.md#optional-shared-palette).

`addFrame(canvas, durationMs)` немедленно снимает копию 2D HTMLCanvasElement или
OffscreenCanvas, затем отдаёт управление перед кодированием. Дожидайтесь каждого
вызова перед следующим кадром или `finish()`. Все кадры должны иметь одинаковые
положительные размеры, не более 65535 по каждой оси — предел GIF. Длительности
должны быть конечными и находиться в диапазоне от 10 до 655350 мс; они округляются
до ближайших 10 мс. GIF-плееры могут увеличивать короткие задержки; 50 мс —
практичный шаг временной шкалы. Время рисования и реальное время кодирования
не влияют на длительность GIF. Canvas остаётся у приложения и не изменяется.
Для canvas с ограниченным доступом к пикселям операция завершается ошибкой чтения.

Для синхронных/сторонних кодировщиков и старых Worker-файлов смешивание прозрачности
выполняется частями, поэтому подготовку можно отменить между
порциями. Внутренний ориентир — около 4 мс на задачу; между порциями используется
MessageChannel, при его отсутствии — таймер. Это не гарантия задержки: полный снимок,
его копирование и синхронный вызов кодека остаются непрерываемыми. Отмена и `dispose()`
снимают ожидающую задачу и освобождают собственный снимок, не передавая неполный кадр.

`finish()` требует хотя бы один кадр, возвращает Blob и освобождает кодировщик.
Каждый экземпляр создаёт один GIF. `dispose()` допускает повторные вызовы,
отменяет ожидающие операции и освобождает ресурсы кодировщика. Неверные данные
кадра, изменение размеров и ошибки кодировщика делают дальнейший экспорт невозможным.
Одновременные вызовы отклоняются, не отменяя текущую операцию. Возможные состояния:
`ready`, `encoding`, `finished`, `failed`, `aborted` и `disposed`.

Встроенный адаптер постепенно кодирует полные кадры с отдельными палитрами,
сохраняя сжатый результат вместо всех исходных кадров. Обработка каждого кадра
синхронна и выполняется в вызывающем потоке; отмена обрабатывается между кадрами.
Для тяжёлых кадров используйте готовый адаптер `/gif/worker`, OffscreenCanvas в Worker или передайте асинхронный
адаптер с Worker; автоматического пула Worker нет. Байты GIF и итоговый Blob
занимают память, поэтому ограничивайте размеры и число кадров. Размер файла
зависит от визуальной сложности; анимация шириной 800 px и длиной 6–10 секунд —
целевой сценарий, а не гарантия файла размером 2–3 МБ.

### Worker-адаптер и прогресс (0.4.0)

```ts
import { createGifExporter } from '@grundyjs/canvas-take/gif';
import { createGifWorkerEncoder } from '@grundyjs/canvas-take/gif/worker';

const gif = createGifExporter({
    encoder: createGifWorkerEncoder({ maxColors: 128, quality: 'high' }),
    totalFrames: 121,
    onProgress({ phase, framesEncoded, totalFrames, durationMs }) {
        console.log(phase, framesEncoded, totalFrames, durationMs);
    },
});
// Последовательно: await gif.addFrame(canvas, durationMs), затем await gif.finish().
```

Квантование и кодирование выполняются в отдельном module Worker. Чтение canvas
и собственная копия снимка остаются в вызывающем потоке. Каждый экспортёр
владеет одним Worker и завершает его при успехе, ошибке, отмене или `dispose()`.
Буферы пикселей передаются без копирования; исходный canvas не меняется.
Требуется поддержка Worker; автоматического перехода к синхронному кодированию нет.

Начиная с 0.6.1 смешивание прозрачности также выполняется в этом
Worker, если runtime сообщает поддержку. Старые Worker-файлы и сторонние кодировщики
сохраняют обработку частями в вызывающем потоке. Обёртка только с публичными методами
использует тот же совместимый путь. Новых опций и обязательных ассетов нет; подробности
и измерения — в [описании подготовки в Worker](../docs/gif-worker-preparation.md).
В опубликованной 0.6.0 смешивание ещё выполняется в вызывающем потоке.

При прямом импорте в браузере размещайте `gif-worker.js`, `gif-worker-runtime.js`
и `gifenc.js` рядом, с MIME-типом JavaScript. Для сборщика проверьте, что Worker
и его зависимости попали в результат сборки. При необходимости скопируйте runtime
и `gifenc.js` в один публичный каталог и передайте `workerUrl: '/assets/gif-worker-runtime.js'`.
Путь пакета `/gif/worker-runtime` предназначен для разрешения адреса ресурса,
а не для импорта в основном потоке. Учитывайте same-origin и CSP `worker-src`;
Blob URL и встроенный код Worker не требуются.

`timeoutMs` по умолчанию равен 30000 мс **на каждый запрос**: запуск, отдельный кадр
и финализацию. При тайм-ауте, ошибке загрузки или передачи сообщения ожидающие
операции отклоняются, а Worker завершается.

`onProgress` работает с любым кодировщиком. Неизменяемый снимок приходит после
успешного кадра (`encoding`), перед финализацией (`finalizing`) и при результате
`finished`, `failed`, `aborted` или преждевременном `disposed`. Начального события нет.
`framesEncoded` и `durationMs` учитывают только завершённые кадры с округлёнными
длительностями GIF. Необязательный `totalFrames` — положительное безопасное целое
для отображения, а не ограничение числа кадров; без него поле отсутствует.
Полное число кадров ещё не означает завершение финализации. Процент и ETA
автоматически не вычисляются. Исключения наблюдателя игнорируются; из него можно
отменить или освободить экспортёр. `dispose()` после конечного результата
не создаёт дополнительного события.

### Подключение другого кодировщика

Реализуйте экспортируемый контракт `GifEncoderFactory`:

```ts
import type { GifEncoderFactory } from '@grundyjs/canvas-take/gif';

const encoder: GifEncoderFactory = ({ repeat }) => ({
    addFrame({ data, width, height, durationMs }) {
        // Pass the opaque RGBA snapshot to your codec; may return Promise<void>.
    },
    async finish() {
        // Return complete GIF bytes as Uint8Array.
        return encodedBytes;
    },
    dispose() {
        // Drop buffers, terminate owned Workers, settle pending operations.
    },
});
```

Каждый вызов фабрики должен создавать новый кодировщик и учитывать переданное число
повторов. Экспортёр вызывает методы последовательно и вызывает `dispose()` один
раз при успехе, ошибке или отмене. Адаптер может передать принадлежащий ему буфер
кадра в Worker; он должен освобождать ссылки на кадр после каждой операции
и поддерживать dispose во время ожидающей операции. Отмена немедленно отклоняет
операции экспортёра, но внешнюю работу очищает адаптер. Синхронную работу кодека
нельзя прервать в том же потоке. Исключения очистки подавляются, чтобы сохранить
основной результат операции.

После сборки запустите `node examples/server.cjs` и откройте
`http://127.0.0.1:3012/canvas-take/examples/gif.html` — отдельный пример покадрового
экспорта с отменой, предпросмотром и скачиванием. Обоснование выбора кодека
и измеренные размеры модулей приведены в [docs/gif-encoder.md](../docs/gif-encoder.md).

Если собранный AlgiViz находится в соседнем каталоге `algiviz`, откройте
`http://127.0.0.1:3012/canvas-take/examples/gif-bfs.html` для интеграции с настоящим
BFS. Ранее проверенный результат: 800×560, 141 кадр, 9 секунд с удержанием последнего
кадра 2 секунды, около 1,60 МБ. Пример использует существующие алгоритм и рендерер
AlgiViz и не изменяет тот проект.

## Экспорт APNG (с версии 0.7.0)

APNG доступен через отдельные публичные точки входа начиная с версии 0.7.0.

```js
import { createApngExporter } from '@grundyjs/canvas-take/apng';
import { createApngWorkerEncoder } from '@grundyjs/canvas-take/apng/worker';

const exporter = createApngExporter({ encoder: createApngWorkerEncoder(), plays: 3 });
try {
    await exporter.addFrame(canvas, 55); // Полный прозрачный снимок; следующий кадр рисует приложение.
    const blob = await exporter.finish(); // image/apng, расширение .apng
} finally {
    exporter.dispose();
}
```

Задержки — точные целые миллисекунды от 1 до 65535. Один кадр сохраняет метаданные анимации;
одинаковые кадры и прозрачное стирание не теряются. Worker хранит входы до finish; лимит сырых
данных 64 МиБ по умолчанию не ограничивает всю пиковую память. Для отмены передайте AbortSignal;
дожидайтесь каждой операции. Файл Worker доступен через `@grundyjs/canvas-take/apng/worker-runtime`.
[Описание API и развёртывания](../docs/apng-export.md) охватывает лимиты, прогресс, свой кодировщик,
URL Worker и ограничения просмотрщиков. [Пример](../examples/apng.html) использует публичные импорты.

## Экспорт animated WebP (с версии 0.8.0)

Animated WebP доступен через отдельные публичные точки входа начиная с версии 0.8.0.

```js
import { createWebpExporter } from '@grundyjs/canvas-take/webp';
import { createWebpWorkerEncoder } from '@grundyjs/canvas-take/webp/worker';
const exporter = createWebpExporter({ encoder: createWebpWorkerEncoder({ lossless: true }), plays: 3 });
try {
    await exporter.addFrame(canvas, 55);
    // Нарисуйте следующий полный кадр, затем дождитесь его приёма.
    await exporter.addFrame(canvas, 2000);
    const blob = await exporter.finish(); // image/webp, расширение .webp
} finally { exporter.dispose(); }
```

Контроллер принимает выбранный кодировщик; готовый libwebp-адаптер владеет отдельным module Worker.
Поддержаны прозрачность, точные задержки в файле, прогресс, лимиты и отмена.
[Руководство](../docs/webp-export.md), [пример](../examples/webp.html) и
[проверки установленного пакета и Next.js](../docs/drafts/webp-public-verification.md) описывают
отдельные runtime/WASM ассеты и ограничения.

## Использование в браузере и на сервере

Для записи нужен браузер с `canvas.captureStream`, `MediaRecorder` и `MutationObserver`.
Импорт модуля не обращается к этим API; создание рекордера проверяет поддержку
захвата и кодировщика. Реализации записи для Node.js нет. Поддержка кодеков
определяется во время выполнения, а не по названию браузера.

Интеграционный пример ранее проверен настоящей записью VP9 в 1920×1080.
Это не обещание, что любой браузер создаст WebM или MP4. Canvas с содержимым
из другого источника без CORS может оказаться недоступен для захвата.

## Проверки при разработке

В [проекте общих механизмов экспорта](../docs/drafts/shared-export-mechanisms.md) сопоставлены
текущие реализации GIF, офлайн-видео и записи. [Критерии совместимости](../docs/drafts/shared-export-compatibility.md)
задают проверки выделения внутренних частей. [Отчёт общего RGBA](../docs/drafts/shared-rgba-verification.md)
описывает первый реализованный шаг; публичный API сохранён.
[Оценка deferred](../docs/drafts/shared-deferred-evaluation.md) сохраняет небольшие локальные
реализации и фиксирует проверки идентичности Promise, порядка выполнения и ошибок.
[Отчёт хранения выходных байтов](../docs/drafts/shared-paged-bytes-verification.md) описывает общее
хранилище MP4/WebM, совместимость записей по позициям и очистку, включённые в 0.6.1.
[Оценка оставшихся механизмов](../docs/drafts/shared-export-policy-evaluation.md) сохраняет локальные
правила времени, владения, отмены и прогресса и фиксирует условия будущего выделения.
[Проект APNG](../docs/drafts/apng-export.md), [прототип backend](../docs/drafts/apng-backend-spike.md),
[проверки контроллера](../docs/drafts/apng-controller-verification.md) и
[отчёт интеграции Worker](../docs/drafts/apng-integration-verification.md) сохраняют результаты предыдущих этапов.
Актуальные публичные импорты и размещение файлов описаны в [руководстве APNG](../docs/apng-export.md).
[Исследование animated WebP](../docs/drafts/webp-backend-research.md) сравнивает кандидатов backend
и сохраняет проверки реальных Worker и независимых декодеров предыдущего этапа.
[Проверочный backend libwebp](../docs/drafts/webp-libwebp-backend.md) сохраняет воспроизводимую
WASM-сборку на Windows, проверки анимации, отмены внутри кодировщика и освобождения ресурсов.
[Проект контроллера WebP](../docs/drafts/webp-export.md) описывает подключаемый кодировщик,
Worker, прогресс, лимиты и владение буферами. [Проверки приватного контроллера](../docs/drafts/webp-controller-verification.md)
охватывают тестовые кодировщики, временную шкалу, прогресс, отмену и буферы.
[Приватная Worker-интеграция](../docs/drafts/webp-worker-verification.md) подключает настоящий libwebp/WASM
и сохраняет проверки протокола, ресурсов и независимого декодирования всей анимации,
включая проверки настоящих canvas и Worker в Chromium/Firefox.
Публичные импорты текущей сборки описаны в [руководстве WebP](../docs/webp-export.md);
новые точки входа доступны с версии 0.8.0.

`npm test` запускает модульные тесты и проверки Node Worker, а `npm run test:package`
проверяет установку упакованной библиотеки в отдельный проект. Для настоящих браузеров
сначала выполните `npx playwright install chromium firefox`, затем `npm run test:browser`.
Проверяются запись видео, офлайн MP4/AAC, WebM/Opus, GIF и APNG, отмена, повторный экспорт, освобождение
ресурсов и независимое декодирование звука/временной шкалы. `npm run test:next` проверяет сборку
упакованной библиотеки с Next.js/Turbopack. Подробности — в
[описании проверок GIF](../docs/gif-encoder.md#verification).

`npm run test:webp:package` проверяет публичные WebP-типы, Node-импорты, ассеты и текущую документацию
установленного tarball, включая версию в сгенерированном PROVENANCE.
`npm run test:webp:package:browser` также проверяет реальные Worker и пример из пакета.
`npm run test:next:webp` проверяет default/package/copied URL Worker и WASM в production Next.js.
CI выполняет обе браузерные команды в Chromium и Firefox: отмену, завершение Worker и независимое
декодирование повторного экспорта. Результаты и диагностика сбоев сохраняются в артефактах.
Подробности — в [отчёте о проверках WebP в CI](../docs/drafts/webp-ci-verification.md).

`npm run test:next:video` проверяет публичный API внешнего экспорта MP4/WebM из установленного
tarball и production-сборки Next.js в Chromium и Firefox. CI сохраняет результаты декодирования
и журналы. [Отчёт о проверке](../docs/drafts/external-video-public-implementation-verification.md)

`npm run test:apng:package` проверяет публичные APNG-типы и реальные Worker из установленного tarball.
`npm run test:next -- --apng-browser` дополнительно проверяет в браузерах сборку Next.js и
три варианта URL Worker: автоматический, через package entry и явно скопированный файл.

`npm run test:release-video` устанавливает tarball кандидата и из его ассетов экспортирует
10-секундный MP4 H.264/AAC, 1080×1920. Проверяет все 300 декодированных кадров,
480 000 аудиосэмплов представления, воспроизведение, размеры и четыре A/V-маркера.
MP4 и метрики сохраняются в `test-results/release-video/`.

Та же команда проверяет WebM VP8/Opus с точным числом сэмплов, удержанием последнего
кадра и A/V-маркерами, а также совпадающие по байтам GIF через sync/Worker после отмены
и повторного экспорта. Все браузерные ассеты берутся из установленного tarball.

Для сравнения производительности GIF-адаптеров выполните `npm run benchmark:gif`
(короткий прогон: `npm run benchmark:gif -- --quick`). Матрица разрешений и длительностей,
границы измерений и ограничения описаны в [методике бенчмарка](../docs/gif-benchmark.md).

Команда `npm run benchmark:gif:lifecycle` измеряет память процессов, доставку отмены,
завершение операции и освобождение ресурсов при повторных экспортах. Короткая проверка:
добавьте `-- --quick`. Методика, контроль GC и результаты — в [отчёте памяти и отмены](../docs/gif-memory-benchmark.md).

`npm run benchmark:gif:preparation` сравнивает задержки с контроллером до обработки
частями; `-- --tune` сравнивает планировщики и бюджеты, `-- --quick` запускает короткую
проверку. Результаты и границы измерений — в [отчёте подготовки](../docs/gif-preparation-benchmark.md).

`npm run benchmark:gif:worker-preparation` сравнивает Worker-ассеты 0.6.0 с новым raw-путём:
память процессов, отмену, throughput и повторные экспорты. `-- --quick` — короткая проверка,
`-- --full` добавляет десятисекундные случаи памяти. Прежний бенчмарк подготовки намеренно
измеряет обработку частями через обёртки публичных методов; новый проверяет реальные raw-сообщения.

Команда `npm run benchmark:gif -- --compare-opacity` сравнивает код до оптимизации
с текущим на непрозрачных кадрах, смешанной прозрачности и полупрозрачных градиентах.

## Лимиты GIF (с версии 0.5.0)

Пример `examples/gif.html` позволяет задать все три лимита. Значения по умолчанию
соответствуют его анимации: 800×450 пикселей, 121 кадр и 8 000 мс с финальной паузой.
Пустое поле отключает дополнительный лимит. При превышении пример объясняет, что
увеличить, и возвращает настройки для повтора. Новый запуск убирает предыдущие
ссылку скачивания и превью, чтобы старый результат не показывался после ошибки.

В `createGifExporter` можно задать ограничения, одинаковые для синхронного и Worker-адаптеров:

```js
const gif = createGifExporter({
    encoder: createGifWorkerEncoder(),
    maxFramePixels: 1920 * 1080,
    maxFrames: 600,
    maxDurationMs: 30_000
});
try {
    await gif.addFrame(canvas, 50);
    const blob = await gif.finish();
} catch (error) {
    // При превышении лимита addFrame отклоняется с RangeError и именем лимита.
    console.error(error);
} finally {
    gif.dispose();
}
```

Каждое значение — положительное безопасное целое число. Без параметра дополнительного
ограничения по нему нет; ограничения формата GIF сохраняются. Границы включительны:
`maxFramePixels` ограничивает `width * height`, `maxFrames` — число успешно закодированных
кадров, `maxDurationMs` — сумму длительностей после округления каждого кадра до 10 мс.
Два кадра по 54 мс занимают 100 мс, кадр на 55 мс — 60 мс. Повторное воспроизведение
не умножает длительность. `totalFrames` остаётся подсказкой для прогресса и не связан с `maxFrames`.

Неверное значение вызывает `RangeError` при создании, до выделения кодировщика или Worker.
При превышении лимита `addFrame` отклоняется до чтения пикселей и передачи кадра кодировщику.
Экспортер переходит в конечное состояние `failed`, сообщает один снимок прогресса ошибки
с ранее завершёнными кадрами, удаляет обработчик отмены и освобождает кодировщик, включая
завершение принадлежащего ему Worker. Получить частичный GIF через `finish` после ошибки
нельзя; для повтора нужен новый экспортер. Исходный canvas сохраняется. Лимиты ограничивают
входную работу, но не задают точный предел памяти или размера файла.

## Выпуск версии

Запустите `npm test` и `npm run test:package`: последняя команда упаковывает архив,
устанавливает его в изолированное приложение и проверяет декларации TypeScript
и импорты во время выполнения. Архив содержит dist, README, LICENSE, CHANGELOG
и метаданные пакета. Исходный код и задачи:
[urffin/canvas-take](https://github.com/urffin/canvas-take). API версии 0.x может
меняться в следующих минорных релизах.

После успешного CI для коммита релиза опубликуйте стабильный GitHub Release
с тегом `v<package version>`. Workflow `npm-publish.yml` проверяет согласованность
версий, тестирует приложение с упакованным пакетом и публикует с OIDC/provenance.
Перед первым автоматическим релизом настройте npm trusted publisher для владельца
`urffin`, репозитория `canvas-take` и workflow `npm-publish.yml`. Токен npm
не используется. Публикация — отдельное действие сопровождающего проекта.
