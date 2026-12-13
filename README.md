# MyCanvas

MyCanvas는 Excalidraw 편집기를 사용해 프로젝트별로 그림과 메모를 저장하는 개인용 웹앱입니다.

Docker Desktop을 실행하고 이 저장소 폴더에서 아래 명령을 실행한 뒤 [MyCanvas](http://127.0.0.1:5001)를 엽니다.

- macOS: `./start-mac.sh`
- Windows PowerShell: `.\start-windows.bat`
- Windows 명령 프롬프트: `start-windows.bat`

프로젝트를 만든 뒤 Markdown으로 설명을 작성하거나 캔버스를 추가합니다. 캔버스 편집은 자동 저장됩니다. 기존 `.excalidraw` 파일은 프로젝트에서 새 캔버스로 가져올 수 있습니다. 편집기 메뉴에서 `.excalidraw`, PNG, SVG로 내보낼 수 있습니다.

프로젝트 데이터는 저장소 폴더의 `data/projects/`에 저장됩니다. 각 프로젝트에 `project.json`, `description.md`, `canvases/`가 있습니다. 백업하거나 다른 컴퓨터로 옮길 때는 앱을 중지하고 `data/` 전체를 복사합니다. 같은 캔버스를 두 탭에서 동시에 편집하면 마지막 저장이 반영됩니다.

자세한 실행 명령은 [AGENTS.md](AGENTS.md)에 있습니다.
