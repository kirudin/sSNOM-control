# Delay Stage Control User Manual

## 1. 시작 방법

1. `run_delaylim.bat`를 더블클릭합니다.
2. Python API 서버가 실행됩니다.
3. 브라우저가 열리면 `Connect`를 누릅니다.
4. 연결 후 `Homing`이나 `Motion control`을 사용할 수 있습니다.

## 2. 탭별 기능

### Version

- 앱 버전과 업데이트 날짜를 확인합니다.
- `API RTT`, `Device poll`은 통신 반응 시간을 보여줍니다.
- Bright / Dark 테마를 전환할 수 있습니다.

### Connection

- 장비 연결과 연결 해제를 담당합니다.
- `Connect`는 통신 세션을 열고,
- `Disconnect`는 통신만 닫습니다.

### Homing

- 홈 동작을 시작합니다.
- 동작 중에는 다른 모션 버튼이 잠깁니다.

### Time zero

- `Time zero (um)` 위치와 `ps`, `Delay sign`을 설정합니다.
- Stage Schematic와 current 표시의 시간 변환 기준이 됩니다.

### Units

- `Abs / T0` 토글로 Parameter Monitor의 표시 단위를 전환합니다.
- Absolute 좌표와 time-zero 기준 표시를 빠르게 바꿔 볼 수 있습니다.

### Stage Schematic

- 현재 위치, A/B 타겟, time zero 위치를 시각적으로 보여줍니다.
- `Current`는 화면 표시용으로 부드럽게 움직입니다.

### Motion control

- `A target`, `B target`, `Velocity`, `Accel/Decel time`를 설정합니다.
- `apply`를 눌러 실제 장비에 반영합니다.
- `Go to A`, `Go to B`는 A/B 타겟으로 이동합니다.
- `Step`는 현재 위치 기준의 임시 이동입니다.
- `Go to T0`는 time zero 위치로 임시 이동합니다.
- `repeat A <-> B`는 A/B 반복 이동입니다.
- `set default`는 기본값으로 되돌립니다.

### Parameter Monitor

- 현재 위치, Velocity, Accel time, A/B, 예상 시간, 실제 시간을 보여줍니다.
- Status Bits LED로 장비 상태를 확인합니다.

### Messages

- 경고와 알람을 보여줍니다.
- `clear` 버튼으로 메시지를 지울 수 있습니다.

## 3. 기본 동작 규칙

- `Motion control` 입력값은 `apply`를 눌러야 장비에 반영됩니다.
- 이동 중에는 `Stop` 외 버튼이 잠깁니다.
- `Step`과 `Go to T0`는 임시 이동으로 처리되고, 끝나면 기존 모션 설정을 복원합니다.
- 타겟 값은 안전 범위를 벗어나면 경고가 표시됩니다.

## 4. 문제 확인 팁

- 연결이 안 되면 Python API가 실행 중인지 먼저 확인합니다.
- 현재 위치가 이상하면 `Parameter Monitor`의 raw 값과 `Stage Schematic` 표시를 함께 봅니다.
- 장비 응답이 느리면 `API RTT`와 `Device poll` 값을 확인합니다.

