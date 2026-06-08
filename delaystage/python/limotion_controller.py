import re
import time
from dataclasses import dataclass

import serial


class LimotionError(Exception):
    pass


class LimotionConnectionError(LimotionError):
    pass


class LimotionCommunicationError(LimotionError):
    pass


class LimotionResponseError(LimotionError):
    pass


class LimotionValidationError(LimotionError):
    pass


class LimotionTimeoutError(LimotionError):
    pass


@dataclass
class LimotionConfig:
    port: str = "COM2"
    baudrate: int = 38400
    bytesize: int = 8
    timeout: float = 1.0
    parity: str = "N"
    stopbits: float = 1.0


@dataclass
class LimotionLimits:
    min_pos_mm: float = 0.0
    max_pos_mm: float = 100.0
    min_vel_mm_s: float = 0.001
    max_vel_mm_s: float = 500.0
    min_acc_mm_s2: float = 0.001
    max_acc_mm_s2: float = 500.0


@dataclass
class DelayConversionConfig:
    time_zero_pos_um: float = 0.0
    um_per_ps: float = 150.0
    delay_sign: int = 1


class LimotionController:
    # Manual-based engineering conversions:
    # - Position commands/status use um
    # - Velocity uses um/sec
    # - M4024 is accel/decel time in msec, not mm/s^2
    COUNTS_PER_MM = 1000
    VEL_RAW_PER_MM_S = 1000
    ACC_RAW_PER_MM_S2 = 1

    def __init__(
        self,
        config: LimotionConfig,
        limits: LimotionLimits | None = None,
        delay_config: DelayConversionConfig | None = None,
    ):
        self.config = config
        self.limits = limits or LimotionLimits()
        self.delay_config = delay_config or DelayConversionConfig()
        self.target_a_pos = None
        self.target_b_pos = None

    @classmethod
    def mm_to_counts(cls, mm: float) -> int:
        return round(mm * cls.COUNTS_PER_MM)

    @classmethod
    def counts_to_mm(cls, counts: int) -> float:
        return counts / cls.COUNTS_PER_MM

    @classmethod
    def mm_s_to_vel_raw(cls, mm_s: float) -> int:
        return round(mm_s * cls.VEL_RAW_PER_MM_S)

    @classmethod
    def vel_raw_to_mm_s(cls, raw: int) -> float:
        return raw / cls.VEL_RAW_PER_MM_S

    @classmethod
    def mm_s2_to_acc_raw(cls, mm_s2: float) -> int:
        return round(mm_s2 * cls.ACC_RAW_PER_MM_S2)

    @classmethod
    def acc_raw_to_mm_s2(cls, raw: int) -> float:
        return raw / cls.ACC_RAW_PER_MM_S2

    def open(self):
        try:
            ser = serial.Serial(
                port=self.config.port,
                baudrate=self.config.baudrate,
                bytesize=self.config.bytesize,
                parity=serial.PARITY_NONE,
                stopbits=serial.STOPBITS_ONE,
                timeout=self.config.timeout,
            )
            ser.dtr = True
            ser.rts = True
            return ser
        except serial.SerialException as exc:
            raise LimotionConnectionError(
                f"Could not open serial port {self.config.port}: {exc}"
            ) from exc

    @staticmethod
    def _clean_response(raw: bytes) -> str:
        raw = re.sub(rb"[\x00-\x1F\x7F]", b"", raw)
        return raw.decode(errors="replace").strip()

    def send_command(
        self,
        ser: serial.Serial,
        command: str,
        wait_s: float = 0.05,
        allow_empty_response: bool = False,
    ) -> str:
        try:
            ser.reset_input_buffer()
            ser.write(command.encode())
            ser.flush()
            time.sleep(wait_s)
            raw = ser.read(ser.in_waiting or 1)
        except serial.SerialException as exc:
            raise LimotionCommunicationError(
                f"Serial communication failed for command {command.strip()}: {exc}"
            ) from exc

        response = self._clean_response(raw)
        if response == "":
            if allow_empty_response:
                return ""
            raise LimotionResponseError(
                f"Command {command.strip()} returned an empty response."
            )
        return response

    @staticmethod
    def _parse_int_response(command: str, response: str) -> int:
        try:
            return int(response)
        except ValueError as exc:
            raise LimotionResponseError(
                f"Command {command.strip()} returned a non-integer response: {response!r}"
            ) from exc

    def validate_pos_mm(self, value_mm: float, label: str = "position") -> None:
        if not (self.limits.min_pos_mm <= value_mm <= self.limits.max_pos_mm):
            raise LimotionValidationError(
                f"{label} must be between {self.limits.min_pos_mm:.3f} and "
                f"{self.limits.max_pos_mm:.3f} mm. Got {value_mm:.3f} mm."
            )

    def validate_vel_mm_s(self, value_mm_s: float) -> None:
        if not (self.limits.min_vel_mm_s <= value_mm_s <= self.limits.max_vel_mm_s):
            raise LimotionValidationError(
                f"velocity must be between {self.limits.min_vel_mm_s:.3f} and "
                f"{self.limits.max_vel_mm_s:.3f} mm/s. Got {value_mm_s:.3f} mm/s."
            )

    def validate_acc_mm_s2(self, value_mm_s2: float) -> None:
        if not (self.limits.min_acc_mm_s2 <= value_mm_s2 <= self.limits.max_acc_mm_s2):
            raise LimotionValidationError(
                f"acceleration must be between {self.limits.min_acc_mm_s2:.3f} and "
                f"{self.limits.max_acc_mm_s2:.3f} mm/s^2. Got {value_mm_s2:.3f} mm/s^2."
            )

    def validate_motion_raw(self, ini_pos: int, fin_pos: int, vel: int, acc: int) -> None:
        if not (500 <= ini_pos <= 97500):
            raise LimotionValidationError(f"ini_pos must be between 500 and 97500. Got {ini_pos}.")
        if not (500 <= fin_pos <= 97500):
            raise LimotionValidationError(f"fin_pos must be between 500 and 97500. Got {fin_pos}.")
        if not (1 <= vel <= 500000):
            raise LimotionValidationError(f"vel must be between 1 and 500000. Got {vel}.")
        if not (1 <= acc <= 500):
            raise LimotionValidationError(f"acc must be between 1 and 500. Got {acc}.")

    def decode_status_bits(self, status: int) -> dict:
        return {
            "servo_on": bool(status & (1 << 0)),
            "alarm": bool(status & (1 << 1)),
            "stopped": bool(status & (1 << 2)),
            "moving": bool(status & (1 << 3)),
            "plus_limit": bool(status & (1 << 4)),
            "minus_limit": bool(status & (1 << 5)),
            "bit6_reserved": bool(status & (1 << 6)),
            "initialized": bool(status & (1 << 7)),
        }

    def set_delay_reference(
        self,
        time_zero_pos_um: float | None = None,
        um_per_ps: float | None = None,
        delay_sign: int | None = None,
    ) -> None:
        if time_zero_pos_um is not None:
            self.delay_config.time_zero_pos_um = float(time_zero_pos_um)
        if um_per_ps is not None:
            if um_per_ps <= 0:
                raise LimotionValidationError(f"um_per_ps must be positive. Got {um_per_ps}.")
            self.delay_config.um_per_ps = float(um_per_ps)
        if delay_sign is not None:
            if delay_sign not in (-1, 1):
                raise LimotionValidationError(f"delay_sign must be -1 or 1. Got {delay_sign}.")
            self.delay_config.delay_sign = int(delay_sign)

    def calculate_delay_ps(self, pos_um: float) -> float:
        cfg = self.delay_config
        return cfg.delay_sign * (float(pos_um) - cfg.time_zero_pos_um) / cfg.um_per_ps

    def calculate_pos_um_from_delay(self, delay_ps: float) -> float:
        cfg = self.delay_config
        return cfg.time_zero_pos_um + (float(delay_ps) * cfg.um_per_ps / cfg.delay_sign)

    def read_delay_ps(self, ser: serial.Serial) -> float:
        return self.calculate_delay_ps(self.read_pos(ser))

    def get_delay_conversion_state(self) -> dict:
        return {
            "time_zero_pos_um": self.delay_config.time_zero_pos_um,
            "um_per_ps": self.delay_config.um_per_ps,
            "delay_sign": self.delay_config.delay_sign,
        }

    def read_pos(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4100\r\n")
        return self._parse_int_response("M4100", response)

    def read_encoder(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M111\r\n")
        return self._parse_int_response("M111", response)

    def read_status(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4102\r\n")
        return self._parse_int_response("M4102", response)

    def ping(self, ser: serial.Serial) -> dict:
        status = self.read_status(ser)
        pos = self.read_pos(ser)
        return {
            "status": status,
            "pos": pos,
        }

    def read_homing(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4000", wait_s=0.05)
        return self._parse_int_response("M4000", response)

    def read_ini_pos(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4021\r\n")
        return self._parse_int_response("M4021", response)

    def read_fin_pos(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4022\r\n")
        return self._parse_int_response("M4022", response)

    def read_vel(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4023\r\n")
        return self._parse_int_response("M4023", response)

    def read_acc(self, ser: serial.Serial) -> int:
        response = self.send_command(ser, "M4024\r\n")
        return self._parse_int_response("M4024", response)

    def set_ini_pos(self, ser: serial.Serial, value: int) -> str:
        return self.send_command(ser, f"M4021 = {value}\r\n", allow_empty_response=True)

    def set_fin_pos(self, ser: serial.Serial, value: int) -> str:
        return self.send_command(ser, f"M4022 = {value}\r\n", allow_empty_response=True)

    def set_vel(self, ser: serial.Serial, value: int) -> str:
        return self.send_command(ser, f"M4023 = {value}\r\n", allow_empty_response=True)

    def set_acc(self, ser: serial.Serial, value: int) -> str:
        return self.send_command(ser, f"M4024 = {value}\r\n", allow_empty_response=True)

    def configure_motion_raw(
        self,
        ser: serial.Serial,
        ini_pos: int,
        fin_pos: int,
        vel: int,
        acc: int,
    ) -> None:
        self.validate_motion_raw(ini_pos, fin_pos, vel, acc)
        lower = min(ini_pos, fin_pos)
        upper = max(ini_pos, fin_pos)
        self.set_ini_pos(ser, lower)
        self.set_fin_pos(ser, upper)
        self.set_vel(ser, vel)
        self.set_acc(ser, acc)

    def configure_targets_raw(
        self,
        ser: serial.Serial,
        target_a_pos: int,
        target_b_pos: int,
        vel: int,
        acc: int,
    ) -> None:
        self.validate_motion_raw(target_a_pos, target_b_pos, vel, acc)
        self.target_a_pos = target_a_pos
        self.target_b_pos = target_b_pos
        self.configure_motion_raw(
            ser,
            ini_pos=target_a_pos,
            fin_pos=target_b_pos,
            vel=vel,
            acc=acc,
        )

    def get_target_mapping(self) -> dict:
        target_a = self.target_a_pos
        target_b = self.target_b_pos
        if target_a is None or target_b is None:
            return {
                "target_a_pos": None,
                "target_b_pos": None,
                "a_command": None,
                "b_command": None,
            }
        return {
            "target_a_pos": target_a,
            "target_b_pos": target_b,
            "a_command": "ini" if target_a <= target_b else "fin",
            "b_command": "fin" if target_a <= target_b else "ini",
        }

    def read_pos_mm(self, ser: serial.Serial) -> float:
        return self.counts_to_mm(self.read_pos(ser))

    def read_encoder_mm(self, ser: serial.Serial) -> float:
        return self.counts_to_mm(self.read_encoder(ser))

    def read_ini_pos_mm(self, ser: serial.Serial) -> float:
        return self.counts_to_mm(self.read_ini_pos(ser))

    def read_fin_pos_mm(self, ser: serial.Serial) -> float:
        return self.counts_to_mm(self.read_fin_pos(ser))

    def read_vel_mm_s(self, ser: serial.Serial) -> float:
        return self.vel_raw_to_mm_s(self.read_vel(ser))

    def set_ini_pos_mm(self, ser: serial.Serial, value_mm: float) -> str:
        self.validate_pos_mm(value_mm, label="ini_pos")
        return self.set_ini_pos(ser, self.mm_to_counts(value_mm))

    def set_fin_pos_mm(self, ser: serial.Serial, value_mm: float) -> str:
        self.validate_pos_mm(value_mm, label="fin_pos")
        return self.set_fin_pos(ser, self.mm_to_counts(value_mm))

    def set_vel_mm_s(self, ser: serial.Serial, value_mm_s: float) -> str:
        self.validate_vel_mm_s(value_mm_s)
        return self.set_vel(ser, self.mm_s_to_vel_raw(value_mm_s))

    def read_acc_mm_s2(self, ser: serial.Serial) -> float:
        return self.acc_raw_to_mm_s2(self.read_acc(ser))

    def set_acc_mm_s2(self, ser: serial.Serial, value_mm_s2: float) -> str:
        self.validate_acc_mm_s2(value_mm_s2)
        return self.set_acc(ser, self.mm_s2_to_acc_raw(value_mm_s2))

    def start_homing(self, ser: serial.Serial) -> str:
        return self.send_command(ser, "M4000 = 1\r\n", allow_empty_response=True)

    def move_to_ini(self, ser: serial.Serial) -> str:
        return self.send_command(ser, "M4020 = 1\r\n", allow_empty_response=True)

    def move_to_fin(self, ser: serial.Serial) -> str:
        return self.send_command(ser, "M4020 = 2\r\n", allow_empty_response=True)

    def move_to_target_a(self, ser: serial.Serial) -> str:
        mapping = self.get_target_mapping()
        if mapping["a_command"] is None:
            raise LimotionValidationError("Target A/B are not configured yet.")
        return self.move_to_ini(ser) if mapping["a_command"] == "ini" else self.move_to_fin(ser)

    def move_to_target_b(self, ser: serial.Serial) -> str:
        mapping = self.get_target_mapping()
        if mapping["b_command"] is None:
            raise LimotionValidationError("Target A/B are not configured yet.")
        return self.move_to_ini(ser) if mapping["b_command"] == "ini" else self.move_to_fin(ser)

    def stop(self, ser: serial.Serial) -> str:
        return self.send_command(ser, "M4002 = 1\r\n", allow_empty_response=True)

    def _safe_read(self, reader, ser):
        try:
            return reader(ser)
        except LimotionError:
            return None

    def safe_read_pos(self, ser: serial.Serial):
        return self._safe_read(self.read_pos, ser)

    def safe_read_encoder(self, ser: serial.Serial):
        return self._safe_read(self.read_encoder, ser)

    def safe_read_status(self, ser: serial.Serial):
        return self._safe_read(self.read_status, ser)

    def safe_read_homing(self, ser: serial.Serial):
        return self._safe_read(self.read_homing, ser)

    def safe_read_ini_pos(self, ser: serial.Serial):
        return self._safe_read(self.read_ini_pos, ser)

    def safe_read_fin_pos(self, ser: serial.Serial):
        return self._safe_read(self.read_fin_pos, ser)

    def safe_read_vel(self, ser: serial.Serial):
        return self._safe_read(self.read_vel, ser)

    def safe_read_acc(self, ser: serial.Serial):
        return self._safe_read(self.read_acc, ser)

    def is_moving_status(self, status: int) -> bool:
        return self.decode_status_bits(status)["moving"]

    def wait_until_motion_complete(
        self,
        ser: serial.Serial,
        poll_interval_s: float = 0.5,
        timeout_s: float = 120.0,
        stable_reads_required: int = 3,
        require_motion_start: bool = True,
    ) -> dict:
        started = time.time()
        stable_hits = 0
        last = None
        motion_seen = False

        while time.time() - started < timeout_s:
            elapsed = time.time() - started
            pos = self.safe_read_pos(ser)
            status = self.safe_read_status(ser)
            last = {
                "elapsed_s": elapsed,
                "pos": pos,
                "status": status,
            }
            if status is None:
                print(f"t={elapsed:5.1f}s | pos={pos} | status=None | moving=unknown")
                time.sleep(poll_interval_s)
                continue

            moving = self.is_moving_status(status)
            print(f"t={elapsed:5.1f}s | pos={pos} | status={status} | moving={moving}")

            if moving:
                motion_seen = True
                stable_hits = 0
            else:
                if (not require_motion_start) or motion_seen:
                    stable_hits += 1
                    if stable_hits >= stable_reads_required:
                        print("Motion complete based on status.")
                        return {**last, "completed": True, "motion_seen": motion_seen}

            time.sleep(poll_interval_s)

        if last is None:
            last = {
                "elapsed_s": 0.0,
                "pos": None,
                "status": None,
            }
        print("Timeout reached before motion completion.")
        return {**last, "completed": False, "motion_seen": motion_seen}

    def move_to_ini_and_wait(self, ser: serial.Serial, **kwargs) -> dict:
        target = self.read_ini_pos(ser)
        self.move_to_ini(ser)
        result = self.wait_until_motion_complete(ser, **kwargs)
        final_pos = self.safe_read_pos(ser)
        return {
            **result,
            "target_pos": target,
            "final_pos": final_pos,
            "remaining": None if final_pos is None else target - final_pos,
        }

    def move_to_fin_and_wait(self, ser: serial.Serial, **kwargs) -> dict:
        target = self.read_fin_pos(ser)
        self.move_to_fin(ser)
        result = self.wait_until_motion_complete(ser, **kwargs)
        final_pos = self.safe_read_pos(ser)
        return {
            **result,
            "target_pos": target,
            "final_pos": final_pos,
            "remaining": None if final_pos is None else target - final_pos,
        }

    def move_to_target_a_and_wait(self, ser: serial.Serial, **kwargs) -> dict:
        mapping = self.get_target_mapping()
        if mapping["a_command"] is None or mapping["target_a_pos"] is None:
            raise LimotionValidationError("Target A/B are not configured yet.")
        self.move_to_target_a(ser)
        result = self.wait_until_motion_complete(ser, **kwargs)
        final_pos = self.safe_read_pos(ser)
        target = mapping["target_a_pos"]
        return {
            **result,
            "target_name": "A",
            "target_pos": target,
            "final_pos": final_pos,
            "remaining": None if final_pos is None else target - final_pos,
        }

    def move_to_target_b_and_wait(self, ser: serial.Serial, **kwargs) -> dict:
        mapping = self.get_target_mapping()
        if mapping["b_command"] is None or mapping["target_b_pos"] is None:
            raise LimotionValidationError("Target A/B are not configured yet.")
        self.move_to_target_b(ser)
        result = self.wait_until_motion_complete(ser, **kwargs)
        final_pos = self.safe_read_pos(ser)
        target = mapping["target_b_pos"]
        return {
            **result,
            "target_name": "B",
            "target_pos": target,
            "final_pos": final_pos,
            "remaining": None if final_pos is None else target - final_pos,
        }

    def read_all(self, ser: serial.Serial) -> dict:
        return {
            "pos": self.read_pos(ser),
            "status": self.read_status(ser),
            "homing": self.read_homing(ser),
            "ini_pos": self.read_ini_pos(ser),
            "fin_pos": self.read_fin_pos(ser),
            "vel": self.read_vel(ser),
            "acc": self.read_acc(ser),
        }

    def read_all_safe(self, ser: serial.Serial) -> dict:
        return {
            "pos": self.safe_read_pos(ser),
            "status": self.safe_read_status(ser),
            "homing": self.safe_read_homing(ser),
            "ini_pos": self.safe_read_ini_pos(ser),
            "fin_pos": self.safe_read_fin_pos(ser),
            "vel": self.safe_read_vel(ser),
            "acc": self.safe_read_acc(ser),
        }

    def read_all_engineering(self, ser: serial.Serial) -> dict:
        raw = self.read_all(ser)
        return {
            **raw,
            "pos_mm": self.counts_to_mm(raw["pos"]),
            "ini_pos_mm": self.counts_to_mm(raw["ini_pos"]),
            "fin_pos_mm": self.counts_to_mm(raw["fin_pos"]),
            "vel_mm_s": self.vel_raw_to_mm_s(raw["vel"]),
            "acc_mm_s2": self.acc_raw_to_mm_s2(raw["acc"]),
        }
