#!/usr/bin/env python3
"""Generates server/reference/Project/Sources/catalog.4DCatalog (deterministic UUIDs)."""
import pathlib, sys
from xml.sax.saxutils import quoteattr as q

BOOL, LONG, I64, REAL, DATE, TIME, ALPHA, PICT, TEXT, BLOB, OBJ = 1, 4, 5, 6, 8, 9, 10, 12, 14, 18, 21
PK = ("ID", LONG, 'unique="true" autosequence="true" not_null="true"')
GS = ("__GlobalStamp", I64, "", 'visible="false"')
A = lambda name, n=255, extra="": (name, ALPHA, f'limiting_length="{n}" {extra}'.strip())

TRACK = 'trigger_insert="true" trigger_delete="true" trigger_update="true"'
# name, table attrs, table_extra attrs, fields, extra indexes (field name -> (type, unique))
TABLES = [
  ("Companies", "", TRACK, [PK, A("name"), A("city"), ("revenue", REAL, ""), GS], {"name": (7, False)}),
  ("Employees", "", TRACK, [PK, A("firstName", 80), A("lastName", 80), A("email"), ("salary", REAL, ""),
     ("birthDate", DATE, ""), ("startTime", TIME, ""), ("active", BOOL, ""), ("notes", TEXT, ""), ("extra", OBJ, ""),
     ("photo", PICT, ""), ("resume", BLOB, ""), A("clientRef", 64, 'unique="true"'),
     ("companyID", LONG, ""), ("managerID", LONG, ""), GS],
     {"lastName": (7, False), "clientRef": (7, True), "companyID": (3, False), "managerID": (3, False)}),
  ("商品", "", TRACK, [A("コード", 40, 'unique="true" not_null="true"'), A("名称"), ("価格", REAL, ""), GS], {}),
  ("Payslips", "", TRACK, [PK, ("employeeID", LONG, ""), A("period", 7), ("amount", REAL, ""), GS], {"employeeID": (3, False)}),
  ("MobileUsers", 'hide_in_REST="true"', "", [PK, A("login", 80, 'unique="true"'), A("email"), A("passwordHash"),
     A("displayName"), A("roleName", 40), ("companyID", LONG, ""), ("verified", BOOL, ""),
     ("failedCount", LONG, ""), ("lockedUntil", REAL, "")], {"login": (7, True), "email": (7, False)}),
  ("MobileDevices", 'hide_in_REST="true"', "", [PK, A("deviceId", 80, 'unique="true"'), ("userID", LONG, ""),
     A("platform", 20), ("pushToken", TEXT, ""), A("appId", 80), A("updatedAt", 40)], {"deviceId": (7, True), "userID": (3, False)}),
  ("MobileChanges", 'hide_in_REST="true"', "", [PK, A("dataClassName", 80), A("recordKey"), A("operation", 10),
     A("scopeKey", 80), ("loggedAt", REAL, "")], {"dataClassName": (3, False)}),
  ("MobileActionLog", 'hide_in_REST="true"', "", [PK, A("actionKey", 200, 'unique="true"'), A("actionName", 80),
     ("outcome", OBJ, ""), A("loggedAt", 40)], {"actionKey": (7, True)}),
  ("MobileAudit", 'hide_in_REST="true"', "", [PK, A("loggedAt", 40), A("userLogin", 80), A("eventName", 60),
     ("success", BOOL, ""), A("detail")], {}),
  ("MobileMeta", 'hide_in_REST="true"', "", [PK, A("metaName", 80, 'unique="true"'), A("metaValue")], {"metaName": (7, True)}),
  ("__DeletedRecords", "", "", [("ID", I64, 'unique="true" autosequence="true" not_null="true"'), ("__Stamp", I64, ""),
     ("__TableName", TEXT, ""), ("__TableNumber", LONG, ""), ("__PrimaryKey", TEXT, "")], {"__Stamp": (7, False)}),
]
# N-to-1 name, 1-to-N name, many table, fk, one table
RELATIONS = [
  ("employer", "staff", "Employees", "companyID", "Companies"),
  ("manager", "directReports", "Employees", "managerID", "Employees"),
  ("employee", "payslips", "Payslips", "employeeID", "Employees"),
]

def uid(prefix, *parts): return (prefix + "".join(f"{p:04d}" for p in parts)).ljust(32, "0")
T = {t[0]: i + 1 for i, t in enumerate(TABLES)}
F = {t[0]: {f[0]: j + 1 for j, f in enumerate(t[3])} for t in TABLES}
def fref(t, f, ind):
  return (f'{ind}<field_ref uuid="{uid("F", T[t], F[t][f])}" name={q(f)}>\n'
          f'{ind}  <table_ref uuid="{uid("A", T[t])}" name={q(t)}/>\n{ind}</field_ref>\n')

out = ['<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE base SYSTEM "http://www.4d.com/dtd/2007/base.dtd" >\n',
       f'<base name="FourDIonicReference" uuid="{uid("B", 1)}" collation_locale="en-gb">\n  <schema name="DEFAULT_SCHEMA"/>\n']
for name, attrs, extra, fields, _ in TABLES:
  t = T[name]
  out.append(f'  <table name={q(name)} uuid="{uid("A", t)}" id="{t}"{" " + attrs if attrs else ""} prevent_journaling="true">\n')
  for f in fields:
    head = f'    <field name={q(f[0])} uuid="{uid("F", t, F[name][f[0]])}" type="{f[1]}"{" " + f[2] if f[2] else ""} id="{F[name][f[0]]}"'
    out.append(head + (f'>\n      <field_extra {f[3]}/>\n    </field>\n' if len(f) > 3 else '/>\n'))
  out.append(f'    <primary_key field_name={q(fields[0][0])} field_uuid="{uid("F", t, 1)}"/>\n')
  if extra: out.append(f'    <table_extra {extra}/>\n')
  out.append('  </table>\n')
for i, (n1, n2, many, fk, one) in enumerate(RELATIONS, 1):
  out.append(f'  <relation name_Nto1="{n1}" name_1toN="{n2}" uuid="{uid("D", i)}" auto_load_Nto1="false" auto_load_1toN="false" integrity="none" state="1">\n'
    f'    <related_field kind="source">\n{fref(many, fk, "      ")}    </related_field>\n'
    f'    <related_field kind="destination">\n{fref(one, "ID", "      ")}    </related_field>\n  </relation>\n')
for name, _, _, fields, idx in TABLES:
  allidx = {fields[0][0]: (7, True), **idx}
  if "__GlobalStamp" in F[name]: allidx["__GlobalStamp"] = (7, False)
  for f, (ty, un) in allidx.items():
    out.append(f'  <index kind="regular" unique_keys="{str(un).lower()}" uuid="{uid("C", T[name], F[name][f])}" type="{ty}">\n{fref(name, f, "    ")}  </index>\n')
out.append('  <base_extra>\n    <journal_file journal_file_enabled="false"/>\n  </base_extra>\n</base>\n')
dest = pathlib.Path(__file__).parent.parent / "server/reference/Project/Sources/catalog.4DCatalog"
dest.write_text("".join(out), encoding="utf-8"); print(dest)
