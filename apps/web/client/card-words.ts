import type { OwnWords } from "../../../packages/wire/ours.ts";
import { OWN_CHROME } from "../../../packages/wire/v1-first.ts";
import { language, t as all } from "./words.ts";
import { ja } from "./card-words-ja.ts";
import { zh } from "./card-words-zh.ts";

/** The words of a question's card and of the note on top, fetched with them. */
const en = {
  recommended: "Recommended", planReady: "Ready to code?", mendPlan: "Say what to change", grants: { once: "This time only", always: "Keep allowing", deny: "Deny" }, orOwnWords: "Or type your own answer", inPlaceOf: (words: string) => `In place of “${words}”`,
  wholeQuestion: "Whole question", answerInTerminal: "Ovis cannot read this dialog. Answer it in the terminal.", unreadable: "Ovis cannot read this dialog.", ownWords: "Say it in your own words", submit: "Send answer", skip: "Skip question", sendsAll: "Send these answers?", away: "The question is out of view in the terminal.", bringBack: "Show the question", endsAt: (time: string) => `Without an answer it is denied at ${time}.`, kept: "Your answers go in together, once the last question is answered.", notBack: "The question before did not come. Look at the terminal.",
  waitsForConnection: "No connection. Goes out as soon as there is one, within 15 minutes.", answerUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.",
  answerExpired: "No connection for 15 minutes, so this answer was dropped. If the question is still there, answer it again.", answerRefused: "Not answered. Nothing was typed.",
  messageWaits: "No connection. Goes out as soon as there is one.", messageWaitsBriefly: "No connection. Goes out as soon as there is one. Stops trying after 10 minutes.", messageKept: "Held. It goes out when you press Send.", messageKeptBefore: "Held before a restart. Another terminal may stand here now: edit it to send it.", messageExpired: "No connection for 10 minutes, so this message was not sent.", messageHeld: "Not sent — the message before it did not finish.", messageExpiredUnsure: "No answer for 10 minutes. It may have arrived already. Look at the terminal.", messageUnsure: "No answer from the PC. It may have arrived already. Asking again.", messageUnclear: "Typed, but nothing shows that it was taken. Look at the terminal.", messageMissing: "Not in the conversation. If the agent showed an error, it is in the terminal.",
  mayI: { Bash: "Run this command?", Read: "Read this file?", Edit: "Change this file?", Write: "Write this file?", NotebookEdit: "Change this notebook?", WebFetch: "Read this web page?", WebSearch: "Search the web for this?", mcp__ovis__hand_on: "Hand this work to another agent?", [OWN_CHROME]: "Open this in your own Chrome?" } as Readonly<Record<string, string>>, ownChrome: (pc: string, anew?: true) => `As you are signed in there, on ${pc}. ${anew ? "Ovis cannot tell which conversation this is, so you are asked again in the agent’s next turn." : "This conversation does not ask again."} You can take it back in the settings.`, mayUse: (tool: string) => `Use ${tool}?`, unheard: "Nobody knows yet whether Collie heard it.", unwritten: "Not in the conversation: Collie may have ended before that.",
  news: "News from other panes", yes: "Yes", always: "Yes, always", seesTabs: "See which tabs are open in your own Chrome?", no: "No", view: "View", others: (n: number) => `${n} more`,
  ours: {
    text: { " for this session": " for this session", Model: "Model", "Thinking level": "Thinking level" }, about: { "Now: ": "Now: " },
    detail: { "It may read them for as long as it runs": "It may read them for as long as it runs", "Shows first what that allows": "Shows first what that allows", " It may allow more than you see here. Answer it in the terminal.": " It may allow more than you see here. Answer it in the terminal." },
    label: { "Show all choices": "Show all choices", "Allow once": "Allow once", "Allow for this session": "Allow for this session", "Allow for this project": "Allow for this project", "Always allow": "Always allow" },
  } satisfies OwnWords,
};

export type Words = typeof en;

const ko: Words = {
  recommended: "추천", planReady: "코딩을 시작할까요?", mendPlan: "고칠 점을 적어 주세요", grants: { once: "이번만", always: "계속 허용", deny: "거부" }, orOwnWords: "또는 직접 답변 입력", inPlaceOf: (words) => `지금 답 “${words}” 대신`,
  wholeQuestion: "질문 전체", answerInTerminal: "Ovis가 읽지 못하는 질문이에요. 터미널에서 답하세요.", unreadable: "Ovis가 읽지 못하는 질문이에요.", ownWords: "직접 써서 답하기", submit: "답 보내기", skip: "질문 건너뛰기", sendsAll: "이 답들을 보낼까요?", away: "질문이 터미널에서 보이지 않는 곳에 있어요.", bringBack: "질문 보기", endsAt: (time) => `답하지 않으면 ${time}에 저절로 거절돼요.`, kept: "마지막 질문까지 답하면 한꺼번에 전달돼요.", notBack: "앞 질문으로 돌아가지 못했어요. 터미널을 보세요.",
  waitsForConnection: "연결이 없어요. 15분 안에 연결되면 보내요.", answerUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.",
  answerExpired: "15분 동안 연결이 없어 이 답을 버렸어요. 질문이 아직 있으면 다시 답하세요.", answerRefused: "답하지 못했어요. 아무것도 입력하지 않았어요.",
  messageWaits: "연결이 없어요. 연결되면 바로 보내요.", messageWaitsBriefly: "연결이 없어요. 연결되면 바로 보내요. 10분이 지나면 보내지 않아요.", messageKept: "붙잡아 두었어요. 보내기를 누르면 보내요.", messageKeptBefore: "다시 시작하기 전에 붙잡아 둔 메시지예요. 지금은 다른 터미널일 수 있어요. 고치기를 눌러 확인하고 보내세요.", messageExpired: "10분 동안 연결이 없어 이 메시지를 보내지 않았어요.", messageHeld: "앞 메시지가 끝나지 않아 이 메시지는 보내지 않았어요.", messageExpiredUnsure: "10분 동안 답이 없어요. 이미 도착했을 수도 있어요. 터미널을 보세요.", messageUnsure: "PC의 답이 없어요. 이미 도착했을 수도 있어요. 다시 물어보는 중이에요.", messageUnclear: "입력했지만 받아들여졌는지 알 수 없어요. 터미널을 보세요.", messageMissing: "대화에 기록되지 않았어요. 에이전트가 오류를 보였다면 터미널에 있어요.",
  mayI: { Bash: "이 명령을 실행할까요?", Read: "이 파일을 읽을까요?", Edit: "이 파일을 고칠까요?", Write: "이 파일을 쓸까요?", NotebookEdit: "이 노트북을 고칠까요?", WebFetch: "이 웹 페이지를 읽을까요?", WebSearch: "웹에서 이것을 찾을까요?", mcp__ovis__hand_on: "다른 에이전트에게 이 일을 맡길까요?", [OWN_CHROME]: "내 Chrome에서 이 페이지를 열까요?" }, ownChrome: (pc, anew) => `${pc}의 Chrome에 로그인해 둔 그대로 써요. ${anew ? "어느 대화인지 Ovis가 알 수 없어서, 에이전트가 다음 일을 시작하면 다시 물어요." : "이 대화에서는 다시 묻지 않아요."} 설정에서 언제든 거둘 수 있어요.`, mayUse: (tool) => `${tool} 도구를 쓸까요?`, unheard: "콜리가 들었는지 아직 알 수 없어요.", unwritten: "대화에 기록되지 않았어요. 콜리가 듣기 전에 꺼졌을 수 있어요.",
  news: "다른 패널의 소식", yes: "예", always: "예, 항상", seesTabs: "내 Chrome에 열려 있는 탭을 볼까요?", no: "아니요", view: "보기", others: (n) => `외 ${n}개`,
  ours: {
    text: { " for this session": " (이 세션에만)", Model: "모델", "Thinking level": "생각 수준" }, about: { "Now: ": "지금: " },
    detail: { "It may read them for as long as it runs": "실행되는 동안 계속 읽을 수 있어요", "Shows first what that allows": "무엇을 허용하는지 먼저 보여 줘요", " It may allow more than you see here. Answer it in the terminal.": " 여기에 보이지 않는 것까지 허용할 수 있어요. 터미널에서 답하세요." },
    label: { "Show all choices": "모든 선택지 보기", "Allow once": "이번만 허용", "Allow for this session": "이 세션에서 허용", "Allow for this project": "이 프로젝트에서 허용", "Always allow": "항상 허용" },
  },
};

export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
