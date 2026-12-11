[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja-JP.md) · **한국어**

# Sqraft

> AI 기반의 가벼운 UI 디자인 도구 — 데스크톱 앱, 로컬 파일, 오프라인에서도 동작합니다.

프레임, 컴포넌트, 오토 레이아웃, 디자인 토큰, 그라디언트로 인터페이스를 디자인합니다. 같은 기능을 **MCP**로 Claude Code, Cursor 같은 에이전트에 노출하므로 "자연어로 디자인 고치기"가 일급 진입점이 됩니다.

앱은 완전히 로컬에서 동작합니다. 계정도, 클라우드도, 모델 호출도 없습니다. 디자인은 디스크 위의 `.sqraft` 파일 하나입니다.

![Sqraft 에디터](docs/images/editor.png)

## 다운로드

### [⬇ 최신 버전 다운로드](https://github.com/wfdx165/sqraft/releases/latest)

- **macOS 11.7 이상(0.1.2부터) · Apple Silicon** · 약 120 MB · `Sqraft-<버전>-macos-arm64.dmg`
- **macOS 11.7 이상(0.1.2부터) · Intel** · 약 120 MB · `Sqraft-<버전>-macos-x64.dmg`
- **Windows · x64** · 약 100 MB · 미서명 · `Sqraft-<버전>-windows-x64-setup.exe`
- Releases 페이지의 **Assets**에서 Mac에 맞는 `.dmg`(`arm64` / `x64`) 또는 Windows 설치 프로그램을 선택하세요. 해당 `macos` `.zip`은 macOS 자동 업데이트가 내려받는 패키지입니다
- Windows는 Windows 10 22H2 이상 또는 Windows 11(x64)이 필요합니다. Linux는 지원하지 않습니다
- 이전 버전과 업데이트 내용은 [Releases](https://github.com/wfdx165/sqraft/releases)에서 확인할 수 있습니다

## 설치

### macOS

1. 내려받은 `.dmg`를 열고 **Sqraft**를 「응용 프로그램」으로 끌어다 놓습니다
2. 서명과 공증이 완료되어 더블 클릭으로 바로 실행됩니다(직접 허용할 필요 없음)
3. 이후에는 실행할 때 업데이트를 확인합니다. 새 버전은 백그라운드에서 내려받고 툴바에 「재시동하여 업데이트」가 나타납니다. 종료하거나 그 버튼을 누르면 업그레이드가 끝납니다

자동 업데이트를 원하지 않아도 메뉴 **도움말 → 업데이트 확인…**에서 언제든 직접 확인할 수 있습니다.

### Windows

1. `Sqraft-<버전>-windows-x64-setup.exe`를 실행합니다. 설치 프로그램이 서명되지 않아 SmartScreen이 경고합니다. **추가 정보 → 실행**을 선택하세요
2. 마법사에서 설치 폴더를 바꿀 수 있습니다. 기본값은 현재 사용자 설치이며 관리자 권한이 필요 없습니다. 시작 메뉴와 바탕 화면에 바로 가기가 만들어지며, 바탕 화면 것이 필요 없으면 삭제하면 됩니다
3. `.sqraft` 파일을 두 번 클릭하면 Sqraft로 열립니다
4. 업데이트는 수동입니다. 새 버전이 있으면 **다운로드** 칩이 나타나 Releases 페이지를 엽니다. 앱을 제거해도 데이터는 `%APPDATA%\Sqraft`에 남습니다

## 할 수 있는 일

- **벡터 캔버스**: 사각형, 타원, 다각형, 직선, 펜 경로, 텍스트. 무한 캔버스 + 여러 페이지
- **오토 레이아웃**: 방향, 간격, 사방 여백, hug / fill / fixed, 줄바꿈, 드래그로 순서 변경
- **컴포넌트**: 메인 컴포넌트, 인스턴스, 슬롯, 오버라이드와 교체, 컴포넌트 세트와 열거형 변형
- **프로토타입 링크**: 레이어를 클릭해 다른 페이지로 이동하거나 이전 페이지로 돌아갑니다. 즉시 / 페이드 전환, 프레젠테이션 모드의 페이지 스크롤, `H`로 핫스팟 표시
- **디자인 토큰**: 색상, 수치(글자 크기, 모서리 반경, 간격 등), 그라디언트. 한 곳만 바꾸면 전체에 적용됩니다. 엄격 모드에서는 에이전트가 쓴 리터럴 색상을 `TOKEN_REQUIRED`로 거부하고 가장 가까운 토큰을 알려 줍니다
- **편집**: 다중 선택, 영역 선택, 정렬과 분포, 계층 드래그, 그룹, 가이드, 스냅
- **효과**: 드롭 섀도, 내부 섀도, 레이어 블러, 배경 블러
- **그라디언트**: 선형, 방사형, 각도, 다이아몬드 채우기와 선. 캔버스에서 끝점 / 중심 / 반경 / 각도를 직접 끌 수 있고, 색상 스톱은 끌기·삽입·삭제를 지원합니다. 기본 프리셋 6종에 직접 만든 프리셋(로컬 저장)도 쓸 수 있습니다
- **이미지**: 끌어 넣기, 붙여넣기, 자르기, 마스크, 링크 이미지(로컬 캐시). `.svg`를 끌어 놓으면 편집 가능한 벡터로 가져오고, `⌥`를 누른 채 놓으면 이미지로 삽입
- **아이콘**: Lucide 아이콘 라이브러리 내장(2,177개, 24×24, 오프라인 사용 가능). 영어 이름과 자주 쓰는 중국어 별칭으로 검색하고 13개 분류로 둘러볼 수 있습니다. 클릭하거나 캔버스로 끌어 삽입하고, 마우스 오른쪽 버튼으로 그 자리에서 교체할 수 있습니다(크기 16–48)
- **AI 편집**: 필요한 페이지나 하위 트리만 검색·읽기(10만 레이어 파일에서도)하고 MCP로(44개 도구) 노드를 만들고 스타일을 바꿉니다. 쓰기 결과마다 경고(크기 0, 잘린 텍스트, 정의되지 않은 토큰)가 함께 오므로 에이전트가 스스로 고칩니다. 이미지를 읽지 못하는 모델은 화면의 텍스트 요약을 사용할 수 있습니다. 프로토타입 링크도 연결하므로 생성한 디자인을 바로 클릭해 살펴볼 수 있습니다. 도구 호출 1회 = 실행 취소 1회
- **예시**: 웰컴 화면에 로그인, 카드 목록, 개기일식 랜딩 페이지 세 가지 예시가 있어 열어서 뜯어볼 수 있습니다
- **내보내기**: 내보내기 매트릭스가 PNG 1×/2×/4×와 선택적 SVG를 하나의 zip으로 묶고(문서·페이지·레이어 이름으로 명명), 선택 영역이나 활성 페이지에서 PNG / SVG를 단독으로도 내보낼 수 있습니다. 우클릭 `Copy as ▸`로 클립보드에 복사
- **인터페이스 언어**: 中文 / English / 日本語 / 한국어(시스템 언어 자동 따르기 지원)

## AI 연결

Sqraft는 모델을 호출하지 않고 API 키도 필요 없습니다. 앱이 실행되는 동안 로컬에 MCP 엔드포인트를 열어 두므로, 사용 중인 에이전트를 연결할 수 있습니다.

```
http://127.0.0.1:7331/mcp
```

앱은 계속 실행 중이어야 합니다(명령줄 도구가 없고, 클라이언트가 앱을 실행하지도 않습니다). 포트가 사용 중이면 다음 빈 포트로 옮겨가며, 실제 주소는 환영 화면과 **Sqraft → MCP 설정…**(Windows는 파일 메뉴)에 표시됩니다.

**Sqraft → MCP 설정…**을 열고 사용하는 클라이언트를 체크하세요. Sqraft는 자신의 `sqraft` 항목만 쓰고, 쓰기 전에 백업하며, 포트가 바뀌면 주소를 동기화합니다. 쓴 뒤에는 클라이언트를 재시작하세요. 클라이언트가 감지되지 않거나 CLI가 없거나 설정을 쓸 수 없으면 아래 스니펫을 사용하세요. Windows 원클릭 설정은 구현되었지만 실기 검증은 아직입니다. 스니펫은 항상 사용할 수 있습니다.

<details>
<summary>Claude Code</summary>

```bash
claude mcp add --transport http sqraft http://127.0.0.1:7331/mcp
```

</details>

<details>
<summary>OpenCode</summary>

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "sqraft": { "type": "remote", "url": "http://127.0.0.1:7331/mcp" }
    }
  }
}
```

</details>

<details>
<summary>Cursor / 기타 mcpServers 클라이언트</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>


<details>
<summary>Codex</summary>

```toml
[mcp_servers.sqraft]
url = "http://127.0.0.1:7331/mcp"
```

</details>

<details>
<summary>VS Code</summary>

```jsonc
{
  "mcpServers": {
    "sqraft": { "type": "http", "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

<details>
<summary>Zed</summary>

```jsonc
{
  "context_servers": {
    "sqraft": { "url": "http://127.0.0.1:7331/mcp" }
  }
}
```

</details>

엔드포인트는 `127.0.0.1`만 수신하고 `Origin` 헤더가 있는 요청은 거부하지만, **토큰은 없습니다**. 같은 컴퓨터의 다른 프로세스도 연결할 수 있습니다. 여러 클라이언트의 요청은 차례로 실행됩니다.

## 로컬 우선

- 디자인은 디스크 위의 `.sqraft` 파일(zip 컨테이너: 스냅샷 + 이미지 리소스)이며 클라우드에 의존하지 않습니다
- 계정, 백엔드, 텔레메트리가 없습니다. 외부 요청은 업데이트 확인과 직접 추가한 링크 이미지뿐입니다
- 조작 로그는 시스템 로그 디렉터리(macOS: `~/Library/Logs/Sqraft/`)에 기록되며, 메뉴 **도움말 → 로그 폴더 열기**로 바로 열 수 있습니다
- 앱을 삭제하면 앱은 사라지고, 데이터 디렉터리와 환경 설정은 macOS에서는 `~/Library/Application Support/Sqraft/`, Windows에서는 `%APPDATA%\Sqraft`에 남으므로 함께 지울 수 있습니다

## 소스에서 빌드

macOS 11.7 이상(Sqraft 0.1.2부터, Apple Silicon 또는 Intel) 또는 Windows(x64), Node.js 22.12(`.nvmrc` 참고), pnpm 12.23.0이 필요합니다.

```bash
pnpm install
pnpm dev      # 개발 서버, 렌더러 HMR
pnpm test     # 각 패키지의 vitest
pnpm build    # 타입 검사 + 프로덕션 빌드
pnpm dist     # 호스트 플랫폼용 빌드(macOS는 arm64와 x64 dmg와 zip, Windows는 x64 설치 프로그램)
```

`pnpm dist`는 macOS 빌드에 서명하고 공증하므로 Developer ID 인증서와 Apple 공증 자격 증명이 필요합니다. 서명 없는 로컬 확인에는 `pnpm dist:dir`을 사용하세요.

프로젝트 구조와 리뷰 절차는 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고하세요.

## 시스템 요구 사항과 알려진 제한

- **macOS 11.7 이상**, Apple Silicon과 Intel 모두 지원
- **Windows 10 22H2 이상 또는 Windows 11(x64)**. Windows ARM64(Windows on ARM)와 Linux는 지원하지 않습니다
- macOS 버전은 **서명 및 공증 완료** 상태라 첫 실행부터 더블 클릭으로 열립니다(「설치」 참고). Windows 설치 프로그램은 **미서명**이므로 첫 실행 시 SmartScreen 경고가 나타납니다
- 자동 업데이트는 macOS에서만 제공합니다. Windows에서는 새 설치 프로그램을 직접 내려받아 실행합니다
- Figma 파일 가져오기는 지원하지 않습니다. 새 문서를 만들거나 SVG 자산을 개별로 끌어다 놓으세요
- 중국어·일본어·한국어는 각 OS의 글꼴을 사용하므로 같은 문서라도 macOS와 Windows에서 줄바꿈 위치가 달라질 수 있습니다
- 실시간 협업, 계정 시스템, 클라우드 동기화는 없습니다

## 커뮤니티

- 질문과 아이디어: [GitHub Discussions](https://github.com/wfdx165/sqraft/discussions)
- 버그와 기능 요청: [Issues](https://github.com/wfdx165/sqraft/issues)

## 라이선스와 피드백

Sqraft는 [Apache License 2.0](LICENSE)으로 공개되어 있습니다. "Sqraft" 이름과 앱 아이콘은 라이선스 대상이 아니며, 포크는 다른 이름과 아이콘을 사용해야 합니다.

기여를 환영합니다([CONTRIBUTING.md](CONTRIBUTING.md)). 버그나 기능 제안은 [Issues](https://github.com/wfdx165/sqraft/issues)에 남겨 주세요.

---

Sqraft = **Square**(사각형) + **Craft**(공예).
