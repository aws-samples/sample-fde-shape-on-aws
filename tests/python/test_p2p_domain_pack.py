import json
from pathlib import Path

import pytest
from pyshacl import validate
from rdflib import Graph, Namespace
from rdflib.namespace import OWL, RDF, RDFS

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
PACK_ROOT = REPOSITORY_ROOT / "assets" / "p2p" / "domain-pack-p2p-v1"
ONTOLOGY_PATH = PACK_ROOT / "ontology.ttl"
SHAPES_PATH = PACK_ROOT / "shapes.ttl"
VALID_FIXTURE_PATH = PACK_ROOT / "fixtures" / "valid.ttl"
INVALID_FIXTURE_ROOT = PACK_ROOT / "fixtures" / "invalid"
P2P = Namespace("https://project-shape.dev/ontology/p2p/v1#")


def parse_turtle(path: Path) -> Graph:
    return Graph().parse(path, format="turtle")


def validate_fixture(path: Path) -> tuple[bool, Graph, str]:
    conforms, report_graph, report_text = validate(
        data_graph=parse_turtle(path),
        shacl_graph=parse_turtle(SHAPES_PATH),
        ont_graph=parse_turtle(ONTOLOGY_PATH),
        inference="rdfs",
        advanced=True,
        meta_shacl=True,
    )
    return bool(conforms), report_graph, str(report_text)


def test_ontology_declares_required_p2p_concepts_and_line_item_specializations() -> (
    None
):
    ontology = parse_turtle(ONTOLOGY_PATH)
    required_classes = {
        P2P.Supplier,
        P2P.Invoice,
        P2P.PurchaseOrder,
        P2P.GoodsReceipt,
        P2P.LineItem,
        P2P.ExceptionType,
        P2P.ToleranceRule,
        P2P.ApprovalAuthority,
    }

    assert all(
        (concept, RDF.type, OWL.Class) in ontology for concept in required_classes
    )
    assert (P2P.InvoiceLineItem, RDFS.subClassOf, P2P.LineItem) in ontology
    assert (P2P.PurchaseOrderLineItem, RDFS.subClassOf, P2P.LineItem) in ontology


def test_valid_synthetic_fixture_conforms() -> None:
    conforms, _, report_text = validate_fixture(VALID_FIXTURE_PATH)

    assert conforms, report_text


@pytest.mark.parametrize(
    ("fixture_name", "expected_message"),
    [
        (
            "invoice-missing-supplier.ttl",
            "Every Invoice must reference exactly one Supplier.",
        ),
        (
            "invoice-multiple-suppliers.ttl",
            "Every Invoice must reference exactly one Supplier.",
        ),
        (
            "tolerance-missing-percentage-cap.ttl",
            "percentage cap",
        ),
        (
            "tolerance-missing-absolute-cap.ttl",
            "absolute quantity cap",
        ),
        (
            "quantity-exceeds-percentage-cap.ttl",
            "quantity variance exceeds the percentage or absolute tolerance cap",
        ),
        (
            "quantity-exceeds-absolute-cap.ttl",
            "quantity variance exceeds the percentage or absolute tolerance cap",
        ),
        (
            "goods-receipt-before-order.ttl",
            "GoodsReceipt date cannot precede its PurchaseOrder date.",
        ),
    ],
)
def test_invalid_synthetic_fixtures_are_rejected(
    fixture_name: str,
    expected_message: str,
) -> None:
    conforms, _, report_text = validate_fixture(INVALID_FIXTURE_ROOT / fixture_name)

    assert not conforms
    assert expected_message in report_text


def test_retrieval_baseline_contains_ten_executable_ground_truth_queries() -> None:
    baseline = json.loads((PACK_ROOT / "retrieval-baseline.json").read_text())
    data_graph = parse_turtle(PACK_ROOT / baseline["dataset"])

    assert len(baseline["queries"]) == 10
    assert len({query["id"] for query in baseline["queries"]}) == 10

    for query in baseline["queries"]:
        actual = sorted(str(row.entity) for row in data_graph.query(query["sparql"]))
        assert actual == sorted(query["expectedEntitySet"]), query["id"]


def test_metadata_marks_pack_as_customer_independent_and_gated() -> None:
    metadata = json.loads((PACK_ROOT / "asset-template.json").read_text())

    assert metadata["schemaVersion"] == "shape.asset.v1"
    assert metadata["version"] == "1.0.1"
    assert metadata["kind"] == "DOMAIN_PACK"
    assert metadata["recordType"] == "CUSTOM"
    assert metadata["owner"]["primary"]
    assert metadata["publicationState"] == "PUBLISHED"
    assert metadata["source"] == {
        "license": "MIT-0",
        "provenance": "ORIGINAL",
    }
    assert metadata["dataBoundary"] == {
        "customerDataIncluded": False,
        "customerIdentifiersIncluded": False,
        "sanitizedForReuse": True,
    }
    assert metadata["applicability"]["compatibleTargets"]
    assert metadata["proof"]["knownLimitations"]
