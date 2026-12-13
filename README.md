# MyCanvas

MyCanvas는 자유 도형과 장면 카드를 한 화면에서 편집하는 개인용 캔버스입니다.

Docker Desktop을 실행하고 이 저장소 폴더에서 아래 명령을 실행한 뒤 [MyCanvas](http://127.0.0.1:5000)를 엽니다.

- macOS: `./start-mac.sh`
- Windows PowerShell: `.\start-windows.bat`
- Windows 명령 프롬프트: `start-windows.bat`

프로젝트를 만들고 캔버스를 추가한 뒤 장면, 텍스트, 도형, 펜선, 이미지를 함께 배치합니다. 장면 오른쪽에서 다른 장면으로 선을 끌면 스토리 연결이 되고, 빈 공간에 놓으면 새 장면이 생깁니다. 일반 연결은 도구 모음에서 **연결선**을 선택해 추가합니다. **스토리 재생**에서는 시작 장면에서 장면 연결을 따라갑니다.

캔버스는 자동 저장됩니다. **내보내기**에서 편집 가능한 `.mycanvas.json`이나 PNG/SVG로 저장할 수 있습니다. 프로젝트의 **캔버스 파일 가져오기**에서 `.mycanvas.json`과 기존 `.excalidraw`를 열 수 있습니다. 기존 Excalidraw 파일은 도형과 텍스트 등이 새 형식으로 변환되며, 보관된 Excalidraw 원본도 내보내기 메뉴에서 받을 수 있습니다.

프로젝트 데이터는 저장소 폴더의 `data/projects/`에 저장됩니다. 각 프로젝트에 `project.json`, `description.md`, `canvases/`가 있습니다. 백업하거나 다른 컴퓨터로 옮길 때는 앱을 중지하고 `data/` 전체를 복사합니다. 같은 캔버스를 두 탭에서 동시에 편집하면 마지막 저장이 반영됩니다.

자세한 실행 명령은 [AGENTS.md](AGENTS.md)에 있습니다.
