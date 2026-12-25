// The example project (FCV-102): what a fresh local install opens on and what 예시 프로젝트 만들기 creates, as the
// JSON project backup the import takes. A short invented story of a night spent missing the last train, with
// the scene and script node templates the owner plans with (their story's names made generic), in Korean for
// a Korean interface or system and in English otherwise, the English templates condensed to fit textLimits.

const sceneTemplateKo = `## Overview
- 장소·시간: [예: 현관, 밤]
- 변화: [시작 상태] → [끝 상태]
- 요약: [한 문단]

## Inputs
이 장면이 앞에서 받아 쓰는 것. 상태표의 이름으로 적는다.
- [예: 인물A 신뢰, 대화 1에서 한 말]

## 본문 (해당하는 것만 남긴다. 대화 장면은 고정 구간 Beats와 LLM 대화를 함께 쓴다)
### Beats — 고정 장면
1. **[비트 이름]** 변화: [A] → [B]
   [무슨 일이 일어나는지 1~2줄]
   → 연출: [표정 / SFX / 화면]

### 탐색 — 탐색 장면
| 장소 | 단서 | 남는 기록 |
| --- | --- | --- |
| [장소] | [보이는 것] | [상태표 이름] |

### LLM 대화 — 대화 장면
- 형식: [인원], 자유 대화, 입력 최대 [n]번. 남은 입력이 1번이면 마지막 질문 의도로 넘어간다
- 되물으면: [말하면 안 되는 것을 물을 때 인물이 넘기는 방식]
- 인물별 목표: [무엇을 알아내려 하는지]
- 지금 아는 것: [인물별로]
- 말하면 안 되는 것: [여기서 먼저 꺼내면 뒤 장면이 깨지는 것]
- 질문 의도: [무엇을 캐려는지]
- 판정 → 상태 변화: [판정] → [상태 이름 ±n / 기록], 끝까지 정하지 못하면 [기본값]

### 판정 — 결말 판정
| 조건 | 결과 |
| --- | --- |
| [상태 조건] | [다음 장면] |

## Outputs
이 장면이 남기는 것. 상태표의 이름으로 적는다.
- [예: 인물A 신뢰 ±, 단서를 둔 곳]

## Assets (흐름이 굳은 뒤 채운다)
- 배경/CG:
- 인물·표정: [LLM이 고를 수 있는 표정 목록도 겸한다]
- BGM:
- BGS/SFX:
- 화면효과:

## 쓰는 법 (복사할 때 이 칸은 지운다)
- 설계만 적는다. 실제 대사는 대본 노드(대본 템플릿)에 쓴다.
- 대사가 따로 있으니 Beats에는 대사 턴 수 대신 일어나는 일만 적는다.
- Outputs에만 있고 뒤 장면 Inputs에 없으면 버려진 빌드업, Inputs에만 있고 앞 장면 Outputs에 없으면 근거 없는 추궁이다.`;

const scriptTemplateKo = `## 정보
- 장면: [장면 노드 이름]
- 구간: [비트 n / 도입 / LLM / 닫기]
- 등장: [인물]

## 대사
- [그림: \`@장소ref\`] [BGS: 빗소리] [화면: 페이드 인]
- 나레이션: [...]
- 주인공(독백): [...]
- \`@인물A [온화]\`: [...]
- 인물B(문 너머): [...]
- [멈춤]
- [조건: 단서를 둔 곳=가방] 주인공(독백): [...]
- 선택지(단서를 둔 곳): [A]=가방 / [B]=주머니
- [그림: \`@이벤트CG\`]
- 나레이션: [인물이 그림 안에 있는 동안은 표정 태그 없이]
- [UI: 장소 선택]

### [고르는 묶음 이름] (골라 들어가는 장면만)
- [...]
### 공통
- [...]

## LLM 구간 (LLM 장면만)
- 시작 대사 (고정): [...]
- 말투 샘플 (LLM에 보여 줄 2~3줄): [...]
- {자유 대화: 입력 최대 5번}
- 화제 대사 (고정, 질문 의도 2): \`@인물A [표정]\`: [...]
- 닫는 대사 (고정): [...]

## 메모
- [타이밍, 미정 사항]

## 쓰는 법 (복사할 때 이 칸은 지운다)
- 한 줄에 하나씩 목록(-)으로 쓴다. 나중에 게임 엔진 같은 다른 도구로 옮길 때 줄 단위로 그대로 변환된다. 모양이 같은 괄호는 늘 같은 뜻이다. 위 예시의 \`@ref\`는 이 캔버스에 그림 노드가 없어 백틱으로 감쌌으니, 복사한 뒤 백틱을 지운다 (감싼 채로는 연결도 안 되고 깨진 참조로도 안 잡힌다).
- 대사: \`화자: 대사\`. 스탠딩을 띄우는 줄만 \`@인물ref [표정]: 대사\`로 쓰고, 그 그림은 ref가 \`인물ref_표정\`인 노드다 (\`@인물B_실내 [노려봄]\` → \`인물B_실내_노려봄\`). 옷이 바뀌면 인물 ref가 바뀐다 (\`인물B_바깥\`, \`인물B_실내\`). 표정 태그가 없는 줄은 스탠딩을 띄우지 않고 화자에 \`@\`를 붙이지 않는다. 화면 밖 목소리는 \`주인공(독백)\`처럼 괄호로 적는다: \`인물B(문 너머):\`.
- 그림: 배경과 CG 모두 \`[그림: @ref]\`. ref는 그림 노드의 속성 \`ref\`와 똑같이 쓴다 (한글·영문·숫자·_만, 조사는 띄어 쓴다). 그림은 다음 \`[그림: …]\`까지 떠 있고, 그림이 바뀌면 떠 있던 스탠딩은 내려간다. 블러·어둡게는 \`[화면: …]\`으로, 상황마다 정해지는 그림은 \`[그림: {마지막 장소}]\`처럼 중괄호로 쓴다.
- 소리와 효과: \`[SFX: …]\` \`[BGM: …]\` \`[BGS: …]\`, 페이드·흔들림·블러 같은 효과는 \`[화면: …]\`, 한 박자 쉬기는 \`[멈춤]\`. 장소 선택·엔딩 타이틀 같은 화면은 \`[UI: …]\`.
- 조건: 줄 앞에 \`[조건: 상태=값]\`, \`[조건: 상태에 값]\`, \`[조건: 상태에 값 없음]\`을 붙이면 그때만 나온다. 상태와 값은 상태표의 이름만 쓴다. '또는'은 쓰지 않고 두 줄로 나눈다. 중첩과 '아니면'은 없다.
- 선택지: 상태를 정하는 선택지는 \`선택지(상태): 보기=값 / 보기=값\`. 다음 장면을 가르는 선택지는 \`선택지: 보기 / 보기\`로 쓰고, 보기는 나가는 엣지 제목과 똑같이 쓴다. 신뢰 증감은 적지 않는다 (장면 노드와 상태표에 있다).
- 중괄호: 한 줄에 혼자 있으면 실행 중에 채우는 자리(\`{자유 대화: 입력 최대 5번}\`, \`{이름 입력 → 주인공 이름}\`), 줄 안에 있으면 상태표 값(\`{주인공 이름}\`).
- LLM 대사: \`@인물ref [표정]: {LLM: 무엇}\`처럼 대사 자리에 쓴다. 표정을 LLM이 고르면 \`[LLM]\`, 화자까지 LLM이 정하면 \`{LLM: 무엇}\`만 한 줄에. 무엇을 말할지는 장면 노드에만 적는다.
- 자유 대화: \`{자유 대화: 입력 최대 n번}\` 한 줄이 시작 대사와 닫는 대사 사이 전부다. 인물 대사는 LLM이 쓰고, 꼭 그 말로 꺼낼 화제만 \`화제 대사 (고정, 질문 의도 n):\`로 적는다. 입력을 다 쓰면 닫는 대사로 넘어간다.
- \`### 소제목\`은 플레이어가 골라 들어가는 묶음에만 쓴다. 묶음 뒤 모두가 보는 줄은 \`### 공통\`으로 시작한다.
- 다음 장면은 적지 않는다. 장면 순서는 엣지가 정한다.
- 장면 노드와는 방향 없는 엣지로 잇는다. 한 장면에 대본 노드가 여럿이면 순서대로 방향 있는 엣지로 잇는다.
- 노드 제목은 종류를 앞에 붙인다: \`장면 · 이름\`, \`대본 · 장면 이름\`(한 장면에 여럿이면 끝에 번호), LLM 판정은 \`추론 · 장면 이름\`, 그림은 \`배경 · \`, \`CG · \`, \`인물 · \`. 노드의 type에도 같은 말을 넣는다.
- 비트 하나 또는 30줄 안팎에서 끊는다 (본문 5,000자 제한).`;

const sceneTemplateEn = `## Overview
- Place & time: [e.g. front hall, night]
- Change: [start state] → [end state]
- Summary: [one paragraph]

## Inputs
What this scene takes from earlier ones, by state-table name.
- [e.g. Character A's trust, what was said in talk 1]

## Body (keep what applies; a talk scene uses fixed Beats and LLM talk together)
### Beats — fixed scene
1. **[beat name]** change: [A] → [B]
   [what happens, 1–2 lines]
   → staging: [expression / SFX / screen]

### Search — search scene
| Place | Clue | Record left |
| --- | --- | --- |
| [place] | [what is seen] | [state name] |

### LLM talk — talk scene
- Format: [cast], free talk, at most [n] inputs; with 1 left, move to the last question intent
- If asked back: [how a character dodges what must not be said]
- Goal per character: [what they try to learn]
- Known now: [per character]
- Must not say: [what breaks later scenes if raised here]
- Question intent: [what is being probed]
- Verdict → state: [verdict] → [state ±n / record]; if undecided, [default]

### Verdict — ending check
| Condition | Result |
| --- | --- |
| [state condition] | [next scene] |

## Outputs
What this scene leaves, by state-table name.
- [e.g. Character A's trust ±, where the clue was left]

## Assets (fill once the flow settles)
- Background/CG:
- Characters & expressions: [also the list an LLM may pick from]
- BGM:
- BGS/SFX:
- Screen effects:

## How to use (delete when copying)
- Design only; the lines go in a Script node (Script template).
- Lines live there, so Beats say what happens, not how many turns.
- An Output no later Input uses is wasted build-up; an Input no earlier Output gives is an unfounded accusation.`;

const scriptTemplateEn = `## Info
- Scene: [scene node name]
- Part: [beat n / opening / LLM / close]
- Cast: [characters]

## Lines
- [Picture: \`@placeref\`] [BGS: rain] [Screen: fade in]
- Narration: [...]
- Protagonist (inner): [...]
- \`@CharacterA [warm]\`: [...]
- Character B (behind the door): [...]
- [Pause]
- [If: clue spot=bag] Protagonist (inner): [...]
- Choice (clue spot): [A]=bag / [B]=pocket
- [Picture: \`@eventCG\`]
- [UI: pick a place]

### [group name] (scenes the player picks into)
- [...]
### Shared
- [...]

## LLM part (LLM scenes only)
- Opening line (fixed): [...]
- Voice sample (2–3 lines for the LLM): [...]
- {free talk: at most 5 inputs}
- Topic line (fixed, intent 2): \`@CharacterA [look]\`: [...]
- Closing line (fixed): [...]

## Notes
- [timing, open questions]

## How to use (delete when copying)
- One list item (-) per line; another tool, a game engine say, can convert it line by line. A bracket shape always means the same thing. The \`@ref\`s above sit in backticks as this canvas has no picture nodes: drop the backticks after copying.
- Lines: \`Speaker: line\`. Only a line that shows a standing picture is \`@charref [look]: line\`, its picture the node whose ref is \`charref_look\`. Offscreen voices go in brackets: \`Character B (behind the door):\`.
- Pictures: \`[Picture: @ref]\`, the ref spelled as the picture node's \`ref\` prop; it stays up until the next one.
- Sound and effects: \`[SFX: …]\` \`[BGM: …]\` \`[BGS: …]\`, \`[Screen: …]\`, \`[Pause]\`, \`[UI: …]\`.
- Conditions: start a line with \`[If: state=value]\`; one condition per line, no "or".
- Choices: \`Choice (state): option=value / …\` sets a state; \`Choice: option / option\` picks the next scene, each option spelled as an outgoing edge's title.
- Braces alone on a line are filled at run time (\`{free talk: at most 5 inputs}\`); inside a line they are a state value.
- Never write the next scene: edges set the order. Join a script to its scene with an undirected edge.
- Titles start with the kind: \`Scene · name\`, \`Script · scene name\`; put the same word in the node's type.
- Break at a beat or about 30 lines (5,000-character limit).`;

// The act's cards side by side, so the taxi runs under them to the morning ending and no connection has to
// go round a card; each card as tall as the app measures its text, so no body is cut off in either language.
const places = {
  opening: { x: 40, y: 280, width: 244 },
  script: { x: 40, y: 600, width: 300 },
  act1: { x: 460, y: 40 },
  carriage: { dx: 0, dy: 0 },
  conductor: { dx: 256, dy: 0 },
  decide: { dx: 512, dy: 0 },
  morning: { x: 1400, y: 480, width: 244 },
  terminus: { x: 1400, y: 40, width: 244 },
};
const heights = {
  ko: { opening: 216, script: 388, carriage: 176, conductor: 176, decide: 156, morning: 156, terminus: 156 },
  en: { opening: 244, script: 480, carriage: 226, conductor: 226, decide: 182, morning: 204, terminus: 204 },
};
const board = (language, { nodes, containers, edges }) => ({
  type: "fronycanvas-board", version: 2, nodes, containers, edges, start: "opening", ends: ["terminus", "morning"],
  layout: Object.fromEntries(Object.entries(places).map(([id, place]) => [id, { ...place, ...(heights[language][id] && { height: heights[language][id] }) }])),
  decorations: [], files: {}, viewport: { x: 30, y: 20, zoom: 0.8 },
});

const template = (id, name, title, type, body, height) => ({ id, name, title, type, body, props: [], layout: { width: 874, height } });

// Kept in Korean for a Korean interface; e2e and unit tests read this one.
export const exampleProject = {
  type: "fronycanvas-project",
  version: 1,
  project: {
    name: "예시 프로젝트",
    description: "# 예시 프로젝트\n\n막차를 놓친 밤의 짧은 이야기예요. 노드를 컨테이너에 묶고 연결해 갈래를 짜 보세요.\n\n빈 곳을 우클릭해 **노드 만들기**를 고르면 **장면**과 **대본** 템플릿으로 새 노드를 시작할 수 있어요.",
  },
  templates: [
    template("scene", "장면", "장면 · [이름]", "장면", sceneTemplateKo, 1150),
    template("script", "대본", "대본 · [장면 이름]", "대본", scriptTemplateKo, 1000),
  ],
  canvases: [{
    name: "이야기 흐름",
    board: board("ko", {
      nodes: [
        { id: "opening", title: "막차를 놓치다", body: "마지막 열차가 **떠난 승강장**. 그런데 안내판에 없는 열차 한 대가 들어온다.", type: "장면", props: [{ key: "장소", value: "지하철역" }, { key: "시간", value: "자정" }] },
        { id: "script", title: "대본 · 막차를 놓치다", type: "대본", props: [], body: "## 정보\n- 장면: 막차를 놓치다\n- 구간: 도입\n- 등장: 주인공\n\n## 대사\n- [BGS: 빈 승강장의 바람 소리] [화면: 페이드 인]\n- 나레이션: 전광판의 마지막 열차 표시가 꺼진다.\n- 주인공(독백): 5분만 일찍 나왔어도….\n- [SFX: 멀리서 다가오는 열차 소리]\n- 나레이션: 안내판에 없는 열차가 문을 연다.\n- 선택지: 열차에 탄다 / 택시를 부른다" },
        { id: "carriage", title: "빈 객차", body: "불은 켜져 있는데 승객이 아무도 없다. 창밖으로 모르는 역 이름이 스친다.", type: "장면", props: [] },
        { id: "conductor", title: "검표원의 질문", body: "검표원이 표 대신 묻는다. \"어디까지 가시나요?\"", type: "장면", props: [{ key: "인물", value: "검표원" }] },
        { id: "decide", title: "내릴 역을 고른다", body: "다음 역에서 내릴지, 종점까지 갈지 정해야 한다.", type: "선택", props: [] },
        { id: "terminus", title: "새벽의 종점", body: "종점에 내리자 해가 뜬다. 검표원이 말한 곳이 바로 여기였다.", type: "엔딩", props: [] },
        { id: "morning", title: "평범한 아침", body: "창밖으로 익숙한 동네가 보인다. 그 열차는 꿈이었을까.", type: "엔딩", props: [] },
      ],
      containers: [
        { id: "act1", title: "1막", type: "시퀀스", nodes: ["carriage", "conductor", "decide"], props: [{ key: "분위기", value: "수상함" }] },
      ],
      edges: [
        { id: "read-choice", from: "opening", to: "carriage", title: "열차에 탄다", props: [] },
        { id: "leave-choice", from: "opening", to: "morning", title: "택시를 부른다", props: [] },
        { id: "go-end", from: "decide", to: "terminus", title: "종점까지 간다", type: "선택", props: [] },
        { id: "get-off", from: "decide", to: "morning", title: "다음 역에서 내린다", type: "선택", props: [] },
        { id: "hint", from: "conductor", to: "terminus", title: "", type: "복선", directed: false, props: [] },
        { id: "script-of", from: "opening", to: "script", title: "대본", directed: false, props: [] },
      ],
    }),
  }],
};

// The same example in English, for an English interface or system (FCV-049).
export const exampleProjectEnglish = {
  type: "fronycanvas-project",
  version: 1,
  project: {
    name: "Example project",
    description: "# Example project\n\nA short story of a night you miss the last train. Group nodes into containers and connect them to plan the branches.\n\nRight-click an empty spot and choose **Create node** to start a node from the **Scene** or **Script** template.",
  },
  templates: [
    template("scene", "Scene", "Scene · [name]", "Scene", sceneTemplateEn, 1150),
    template("script", "Script", "Script · [scene name]", "Script", scriptTemplateEn, 1000),
  ],
  canvases: [{
    name: "Story flow",
    board: board("en", {
      nodes: [
        { id: "opening", title: "Missing the last train", body: "The last train has **left the platform**. Then a train that is not on the board pulls in.", type: "Scene", props: [{ key: "Place", value: "Subway station" }, { key: "Time", value: "Midnight" }] },
        { id: "script", title: "Script · Missing the last train", type: "Script", props: [], body: "## Info\n- Scene: Missing the last train\n- Part: opening\n- Cast: protagonist\n\n## Lines\n- [BGS: wind on an empty platform] [Screen: fade in]\n- Narration: The last train on the departure board goes dark.\n- Protagonist (inner): Five minutes earlier and I'd have made it….\n- [SFX: a train approaching in the distance]\n- Narration: A train that is not on the board opens its doors.\n- Choice: Get on the train / Call a taxi" },
        { id: "carriage", title: "An empty carriage", body: "The lights are on, but there are no passengers. Station names you don't know flash past the window.", type: "Scene", props: [] },
        { id: "conductor", title: "The conductor's question", body: "Instead of your ticket, the conductor asks: \"How far are you going?\"", type: "Scene", props: [{ key: "Character", value: "Conductor" }] },
        { id: "decide", title: "Choose where to get off", body: "Get off at the next station, or ride to the end of the line.", type: "Choice", props: [] },
        { id: "terminus", title: "Dawn at the terminus", body: "You step off at the terminus as the sun rises. This was the place the conductor meant.", type: "Ending", props: [] },
        { id: "morning", title: "A morning like any other", body: "Your own neighborhood slides past the window. Was that train a dream?", type: "Ending", props: [] },
      ],
      containers: [
        { id: "act1", title: "Act 1", type: "Sequence", nodes: ["carriage", "conductor", "decide"], props: [{ key: "Mood", value: "Uneasy" }] },
      ],
      edges: [
        { id: "read-choice", from: "opening", to: "carriage", title: "Get on the train", props: [] },
        { id: "leave-choice", from: "opening", to: "morning", title: "Call a taxi", props: [] },
        { id: "go-end", from: "decide", to: "terminus", title: "Ride to the end of the line", type: "Choice", props: [] },
        { id: "get-off", from: "decide", to: "morning", title: "Get off at the next station", type: "Choice", props: [] },
        { id: "hint", from: "conductor", to: "terminus", title: "", type: "Foreshadowing", directed: false, props: [] },
        { id: "script-of", from: "opening", to: "script", title: "Script", directed: false, props: [] },
      ],
    }),
  }],
};

export const exampleProjects = { ko: exampleProject, en: exampleProjectEnglish };
