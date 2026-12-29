import { expect, it } from "bun:test";
import { addressIn } from "./address.ts";

it("ends an address where a sentence surely goes on right behind it", () => {
  for (const [written, address] of [
    ["https://a.kr/pull/7907에서", "https://a.kr/pull/7907"], ["https://a.kr/pull/7907에서,", "https://a.kr/pull/7907"], ["https://a.kr/x)입니다.", "https://a.kr/x)"], ["https://a.kr/x?a=1&b=2까지", "https://a.kr/x?a=1&b=2"], ["https://a.kr/x#readme를", "https://a.kr/x#readme"],
    ["http://localhost:3000/에서는", "http://localhost:3000/"], ["http://localhost:3000입니다", "http://localhost:3000"], ["https://a.kr은", "https://a.kr"], ["www.a.kr에서", "www.a.kr"], ["http://localhost:3000然后点击Login按钮", "http://localhost:3000"],
    ["https://a.jp/guide。", "https://a.jp/guide"], ["https://a.cn，然后点击", "https://a.cn"], ["https://a.cn/guide（说明）", "https://a.cn/guide"], ["https://a.jp/x」を", "https://a.jp/x"], ["https://a.jp/guide。次はhttps://b.jp/x", "https://a.jp/guide"],
    ["https://ko.wikipedia.org/wiki/한글。", "https://ko.wikipedia.org/wiki/한글"], ["https://a.kr/x”", "https://a.kr/x"],
  ] as const) expect(addressIn(written)).toBe(address);
});

it("leaves an address the letters that may be its own", () => {
  for (const address of [
    "https://ko.wikipedia.org/wiki/한글", "https://ko.wikipedia.org/wiki/2024년", "https://ko.wikipedia.org/wiki/8월_15일", "https://ko.wikipedia.org/wiki/의도", "https://ko.wikipedia.org/wiki/을지로3가", "https://namu.wiki/w/C언어", "https://namu.wiki/w/은", "https://a.kr/가요",
    "https://ja.wikipedia.org/wiki/Tシャツ", "https://zh.wikipedia.org/wiki/你好，李焕英", "https://zh.wikipedia.org/wiki/你好（电影）", "https://ja.wikipedia.org/wiki/「A」の歌", "https://a.jp/React（入門）/index.html", "https://en.wikipedia.org/wiki/Schindler’s_List",
    "https://map.naver.com/p/search/강남역2번출구", "https://velog.io/@a/React에서-배우기", "https://a.kr/2024년.pdf", "https://a.kr/?q=한글", "https://a.kr/?q=react사용법", "https://a.kr/README.md#3단계", "https://a.kr/docs/v2설명", "https://a.kr/보고서2024최종",
    "https://한글.kr", "https://abc한글.com/x", "https://a.kr/x_(y)?z=1#b", "http://localhost:3000/로그인", "me@a.kr",
  ]) expect(addressIn(address)).toBe(address);
});
