import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import build_places as bp  # noqa: E402


def test_norm_strips_decorations():
    assert bp.norm("신동아 아파트") == "신동아"
    assert bp.norm("금호자이1차아파트") == "금호자이1"
    assert bp.norm("e편한세상 금호") == bp.norm("이편한세상금호")
    assert bp.norm("현대Ⅱ") == "현대2"


def test_name_keys_drop_lot_and_building_numbers():
    assert bp.name_keys("용산파크타워(24-0)") == {"용산파크타워"}
    assert "101동" not in bp.name_keys("이안용산1차(101동)")
    assert "우성" in bp.name_keys("우성101동")
    assert "코오롱하늘채" in bp.name_keys("그린파크(코오롱하늘채)")


def test_osm_keys_skip_unit_only_names():
    assert bp.osm_keys("101동(3-1)", "", "b") == set()
    assert bp.osm_keys("신동아아파트 101동", "", "b") == {"신동아"}


def test_dkey_matches_map_js():
    assert bp.dkey("상도1동") == "상도"
    assert bp.dkey("원효로4가") == "원효로"
    assert bp.hkey("11620", "낙성대동") == "11620|봉천"


import build_shapes as bs  # noqa: E402


def test_stitch_joins_relation_pieces_into_one_ring():
    a = [[0, 0], [0, 1], [1, 1]]
    b = [[0, 0], [1, 0], [1, 1]]  # 거꾸로 이어 붙여야 하는 조각
    rings = bs.stitch([a, b])
    assert len(rings) == 1 and rings[0][0] == rings[0][-1] and len(rings[0]) == 5


def test_parse_keeps_only_closed_ways():
    els = [{"type": "way", "id": 1, "geometry": [{"lat": 0, "lon": 0}, {"lat": 0, "lon": 1}, {"lat": 1, "lon": 1}, {"lat": 0, "lon": 0}]},
           {"type": "way", "id": 2, "geometry": [{"lat": 0, "lon": 0}, {"lat": 0, "lon": 1}]}]
    got = bs.parse(els)
    assert len(got["w1"]) == 1 and got["w2"] == []


def test_simplify_drops_points_on_a_straight_edge():
    ring = [[37.5, 127.0], [37.5, 127.0005], [37.5, 127.001], [37.501, 127.001], [37.501, 127.0], [37.5, 127.0]]
    out = bs.simplify(ring)
    assert [37.5, 127.0005] not in out and out[0] == out[-1]
