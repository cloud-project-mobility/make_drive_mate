"""Reviewed passenger model names for DriveMate. A brand is not proof of assembly origin."""

import unicodedata

SCOPE_VERSION = "domestic-nameplate-v1"
PASSENGER_CATEGORIES = {"승용차", "경차", "SUV"}

# Retain full model names. Do not infer a family or trim by substring matching.
BRANDS = {
    "현대": ("현대자동차", "현대", "Hyundai"),
    "제네시스": ("제네시스", "Genesis"),
    "기아": ("기아", "기아자동차", "Kia", "Kia Motors"),
    "르노코리아": ("르노코리아", "르노삼성", "르노삼성자동차", "르노코리아자동차", "Renault Korea"),
    "한국GM": ("한국GM", "한국지엠", "쉐보레", "GM대우", "대우자동차", "Chevrolet"),
    "KG모빌리티": ("KG모빌리티", "케이지모빌리티", "KGM", "쌍용", "쌍용자동차", "SsangYong"),
}
MODELS = {
    "현대": (
        "아반떼 쏘나타 그랜저 투싼 싼타페 팰리세이드 코나 베뉴 캐스퍼 엑센트 i30 i40 "
        "벨로스터 아이오닉 아이오닉5 아이오닉6 넥쏘 에쿠스 베라크루즈 맥스크루즈"
    ).split(),
    "제네시스": "G70 G80 G90 GV60 GV70 GV80 EQ900".split(),
    "기아": (
        "K3 K5 K7 K8 K9 EV3 EV6 EV9 레이 모닝 프라이드 니로 셀토스 스포티지 쏘렌토 "
        "모하비 스팅어 쏘울 포르테 카렌스 오피러스"
    ).split(),
    "르노코리아": "SM3 SM5 SM6 SM7 QM5 QM6 XM3".split(),
    "한국GM": "스파크 아베오 크루즈 말리부 올란도 트랙스 마티즈 라세티 토스카 윈스톰".split(),
    "KG모빌리티": "티볼리 코란도 렉스턴 토레스 액티언 카이런 체어맨".split(),
}


def key(value):
    value = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return "".join(value.split())


MAKE_LOOKUP = {key(alias): brand for brand, aliases in BRANDS.items() for alias in aliases}
MODEL_LOOKUP = {brand: {key(model): model for model in models} for brand, models in MODELS.items()}
MODEL_LOOKUP["현대"].update({key("소나타"): "쏘나타", key("산타페"): "싼타페"})
MODEL_LOOKUP["기아"][key("소렌토")] = "쏘렌토"


def classify_make_model(make, model):
    """Return only reviewed exact matches. Missing, conflicting and foreign labels need review."""
    maker = key(make).removeprefix("(주)").removesuffix("(주)")
    brand = MAKE_LOOKUP.get(maker)
    name = MODEL_LOOKUP.get(brand, {}).get(key(model))
    return (brand, name) if name else None
