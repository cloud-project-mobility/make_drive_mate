"""Validate an anonymized DriveMate study CSV and print its aggregate Korean report."""
import argparse
import csv
import re
import statistics
import sys
from collections import Counter
from pathlib import Path

TASKS = {"register": "가입·차량 등록", "compare": "현재·6·12개월 비교",
         "evidence": "근거·주의 확인", "defer": "지원 범위 밖 유보 해석"}
QUESTIONS = {"auction_kind": "공매가와 소비자 시세 구분", "future_condition": "미래 비교가 가정임을 이해",
             "reason_for_defer": "유보 이유 설명", "considering_change_2y": "2년 안에 차량 교체 고려"}
SCALES = {"evidence_helpful": "근거의 판단 도움", "task_ease": "전반적 과제 수행 용이성"}
FIELDS = ["id", "role", "consent", "mode", *[f"{task}_{key}" for task in TASKS for key in ("status", "seconds", "errors")],
          *QUESTIONS, *SCALES, "comment"]


def integer(value, low, high, row, key):
    if not re.fullmatch(r"[0-9]{1,7}", value) or not low <= int(value) <= high:
        raise ValueError(f"{row}행 {key} 정수 범위를 확인하세요.")
    return int(value)


def read(stream):
    reader = csv.DictReader(stream)
    if reader.fieldnames != FIELDS:
        raise ValueError("열 머리글이나 순서가 양식과 다릅니다.")
    seen = set()
    included = []
    roles = Counter()
    for position, row in enumerate(reader, 2):
        if None in row or any(v is None for v in row.values()):
            raise ValueError(f"{position}행 열 수가 다릅니다.")
        pid = row["id"]
        if not re.fullmatch(r"P[0-9]{3}", pid) or pid in seen:
            raise ValueError(f"{position}행 익명 ID가 비어 있거나 중복·형식 오류입니다.")
        seen.add(pid)
        if row["role"] not in ("external", "team", "pilot") or row["consent"] not in ("yes", "no"):
            raise ValueError(f"{position}행 참여 유형·동의가 잘못되었습니다.")
        if row["consent"] == "no":
            if any(row[k] for k in FIELDS[3:]):
                raise ValueError(f"{position}행 동의하지 않은 참여자의 응답을 삭제하세요.")
            roles["no_consent"] += 1
            continue
        if row["mode"] not in ("connected", "example"):
            raise ValueError(f"{position}행 사용 환경을 확인하세요.")
        for task in TASKS:
            status, seconds, errors = (row[f"{task}_{k}"] for k in ("status", "seconds", "errors"))
            if status not in ("success", "assisted", "failed", "skipped"):
                raise ValueError(f"{position}행 {task} 결과가 누락되었거나 잘못되었습니다.")
            if status == "skipped":
                if seconds or errors:
                    raise ValueError(f"{position}행 {task} 미시도 행에 측정값이 있습니다.")
            else:
                row[f"{task}_seconds"] = integer(seconds, 1, 7200, position, f"{task}_seconds")
                row[f"{task}_errors"] = integer(errors, 0, 999, position, f"{task}_errors")
        for key in QUESTIONS:
            if row[key] not in ("yes", "no", "skipped"):
                raise ValueError(f"{position}행 {key} 응답 누락·형식 오류입니다.")
        for key in SCALES:
            if row[key] != "skipped":
                row[key] = integer(row[key], 1, 5, position, key)
        if len(row["comment"]) > 400:
            raise ValueError(f"{position}행 의견을 익명 400자 이내로 줄이세요.")
        roles[row["role"]] += 1
        if row["role"] == "external":
            included.append(row)
    return included, roles


def report(stream):
    rows, roles = read(stream)
    n = len(rows)
    out = ["# DriveMate 사용자 평가", "", f"동의한 외부 참여자 {n}명 / 모집 목표 8~12명",
           f"팀 내부 {roles['team']}명 · 예비 진행 {roles['pilot']}명 · 미동의 {roles['no_consent']}명", ""]
    if not n:
        return "\n".join(out + ["현재 외부 응답이 없어 수행률·시간·만족도는 미측정입니다."])
    if n < 8:
        out.extend(["모집 진행 중인 중간 집계입니다.", ""])
    for mode, label in (("connected", "실제 서버"), ("example", "합성 예시")):
        group = [r for r in rows if r["mode"] == mode]
        if not group:
            continue
        out.extend([f"## {label} 환경 · {len(group)}명", "", "| 과제 | 독립 성공/시도 | 도움 후 완료 | 실패 | 미시도 | 완료시간 중앙값(초) | 관찰 오류 합 |",
                    "|---|---:|---:|---:|---:|---:|---:|"])
        for task, title in TASKS.items():
            statuses = Counter(r[f"{task}_status"] for r in group)
            times = [r[f"{task}_seconds"] for r in group if r[f"{task}_status"] in ("success", "assisted")]
            attempted = len(group) - statuses["skipped"]
            median = f"{statistics.median(times):g} (n={len(times)})" if times else "미측정"
            ratio = f"{statuses['success']}/{attempted}" if attempted else "미측정"
            errors = sum(r[f"{task}_errors"] for r in group if r[f"{task}_status"] != "skipped")
            out.append(f"| {title} | {ratio} | {statuses['assisted']} | {statuses['failed']} | {statuses['skipped']} | {median} | {errors} |")
        out.extend(["", "| 이해·상황 질문 | 예/유효 응답 | 미응답 |", "|---|---:|---:|"])
        for key, title in QUESTIONS.items():
            c = Counter(r[key] for r in group)
            denominator = c["yes"] + c["no"]
            ratio = f"{c['yes']}/{denominator}" if denominator else "미측정"
            out.append(f"| {title} | {ratio} | {c['skipped']} |")
        out.extend(["", "| 5점 질문 | 중앙값 | 응답 | 미응답 |", "|---|---:|---:|---:|"])
        for key, title in SCALES.items():
            values = [r[key] for r in group if r[key] != "skipped"]
            med = f"{statistics.median(values):g}" if values else "미측정"
            out.append(f"| {title} | {med} | {len(values)} | {len(group)-len(values)} |")
        out.append("")
    out.extend(["## 관찰 기록", "", "진행자가 익명 의견을 검토해 반복된 오류, 이해하기 어려운 문구, 개선 사항과 재시험 결과를 적습니다.",
                "교체 고려 응답은 32세 직장인 가설의 교체 관심도에 한해 해석합니다. 소규모 편의 표본 결과는 모집단 지표로 일반화할 수 없습니다."])
    return "\n".join(out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    args = parser.parse_args()
    try:
        with args.csv.open(encoding="utf-8-sig", newline="") as stream:
            print(report(stream))
    except (ValueError, OSError, csv.Error) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
