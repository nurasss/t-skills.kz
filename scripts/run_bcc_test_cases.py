import os, sys, requests, datetime, random, hmac, hashlib, re, json, time, shutil
import urllib3
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

session = requests.Session()
session.headers.update({
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
})

# The MAC key is never stored in the repository: pass it via the environment.
KEY_HEX = os.environ.get("BCC_TEST_MAC_KEY", "").strip()
if not re.fullmatch(r"[0-9A-Fa-f]{32,}", KEY_HEX):
    sys.exit("BCC_TEST_MAC_KEY is not set (hex MAC key of the BCC test terminal).")
KEY_BYTES = bytes.fromhex(KEY_HEX)
MERCHANT = os.environ.get("BCC_TEST_MERCHANT_ID", "00000001")
TERMINAL = os.environ.get("BCC_TEST_TERMINAL_ID", "88888881")

# TLS is verified by default. Set BCC_INSECURE_TLS=1 only if the bank's test
# stand presents a certificate that cannot be validated.
VERIFY_TLS = os.environ.get("BCC_INSECURE_TLS") != "1"
if not VERIFY_TLS:
    urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
CURRENCY = "398"
BASE_URL = "https://test3ds.bcc.kz:5445/cgi-bin/cgi_link"
BACKREF = "https://t-skills.kz/thank-you"
NOTIFY_URL = "https://t-skills.kz:443/api/payments/webhook"
CLIENT_IP = os.environ.get("BCC_TEST_CLIENT_IP", "127.0.0.1")
M_INFO = "eyJicm93c2VyU2NyZWVuSGVpZ2h0IjogIjEwODAiLCAiYnJvd3NlclNjcmVlbldpZHRoIjogIjE5MjAiLCAibW9iaWxlUGhvbmUiOiB7ImNjIjogIjciLCAic3Vic2NyaWJlciI6ICI3MDAyMzMzMzMyIn0sICJiaWxsQWRkckxpbmUxIjogItGD0LsuINCQ0LrQvNC10YjQuNGCLCDQtC4gMTIifQ=="

def hmac_sha1(fields):
    buf = "".join(f"{len(str(f))}{f}" for f in fields)
    h = hmac.new(KEY_BYTES, buf.encode("utf-8"), hashlib.sha1).hexdigest().upper()
    return h, buf

def ping_gateway():
    try:
        r = session.post(BASE_URL, data={"TRTYPE": "800", "TERMINAL": TERMINAL}, verify=VERIFY_TLS, timeout=8)
        return r.status_code == 200, r.text
    except Exception as e:
        return False, str(e)

def extract_form_inputs(html):
    inputs = dict(re.findall(r'<input[^>]*name=["\']([^"\']+)["\'][^>]*value=["\']([^"\']*)["\']', html, re.I))
    inputs.update(dict(re.findall(r'<input[^>]*value=["\']([^"\']*)["\'][^>]*name=["\']([^"\']+)["\']', html, re.I)))
    return inputs

def execute_full_purchase(card, exp, exp_year, cvc2, desc, with_fingerprint=False):
    now = datetime.datetime.now(datetime.timezone.utc)
    timestamp = now.strftime("%Y%m%d%H%M%S")
    order = str(random.randint(10000000, 99999999))
    amount = f"{random.randint(450, 950)}.00"
    nonce = "".join(random.choices("ABCDEF0123456789", k=32))
    merch_rn_id = "TSK" + now.strftime("%y%m%d") + "".join(random.choices("0123456789ABCDEF", k=7))

    fields = [amount, CURRENCY, order, MERCHANT, TERMINAL, "0", timestamp, "1", nonce]
    p_sign, mac_src = hmac_sha1(fields)

    raw_req_step1 = (
        f"POST /cgi-bin/cgi_link HTTP/1.1\nHost: test3ds.bcc.kz:5445\nContent-Type: application/x-www-form-urlencoded\n\n"
        f"AMOUNT={amount}&\nCURRENCY={CURRENCY}&\nORDER={order}&\nMERCH_RN_ID={merch_rn_id}&\n"
        f"DESC={desc}&\nMERCHANT={MERCHANT}&\nMERCH_NAME=T-SKILLS.KZ&\nTERMINAL={TERMINAL}&\n"
        f"TIMESTAMP={timestamp}&\nMERCH_GMT=0&\nTRTYPE=1&\nBACKREF={requests.utils.quote(BACKREF)}&\n"
        f"LANG=ru&\nNONCE={nonce}&\nP_SIGN={p_sign}&\nMK_TOKEN=MERCH&\n"
        f"NOTIFY_URL={requests.utils.quote(NOTIFY_URL)}&\nCLIENT_IP={CLIENT_IP}&\nM_INFO={M_INFO}\n\n"
        f"[MAC Source string]:\n{mac_src}"
    )

    step1_data = {
        "AMOUNT": amount, "CURRENCY": CURRENCY, "ORDER": order, "MERCH_RN_ID": merch_rn_id,
        "DESC": desc, "MERCHANT": MERCHANT, "MERCH_NAME": "T-SKILLS.KZ",
        "TERMINAL": TERMINAL, "TIMESTAMP": timestamp, "MERCH_GMT": "0", "TRTYPE": "1",
        "BACKREF": BACKREF, "LANG": "ru", "NONCE": nonce, "P_SIGN": p_sign, "MK_TOKEN": "MERCH",
        "NOTIFY_URL": NOTIFY_URL, "CLIENT_IP": CLIENT_IP, "M_INFO": M_INFO,
    }

    res1 = session.post(BASE_URL, data=step1_data, verify=VERIFY_TLS, timeout=20)
    form_id_match = re.search(r'name=["\']FORM_ID["\'][^>]*value=["\']([^"\']*)["\']', res1.text, re.I)
    form_id = form_id_match.group(1) if form_id_match else ""

    step2_data = {
        "CARD": card, "EXP": exp, "EXP_YEAR": exp_year, "CVC2": cvc2,
        "NAME": "NAME SURNAME", "EMAIL": "student@t-skills.kz", "CVC2_RC": "1",
        "AMOUNT": amount, "CURRENCY": CURRENCY, "ORDER": order, "DESC": desc,
        "MERCHANT": MERCHANT, "TERMINAL": TERMINAL, "TIMESTAMP": timestamp, "MERCH_GMT": "0",
        "TRTYPE": "1", "BACKREF": BACKREF, "LANG": "ru", "NONCE": nonce, "P_SIGN": p_sign,
        "MK_TOKEN": "MERCH", "FORM_ID": form_id,
    }
    res2 = session.post(BASE_URL, data=step2_data, verify=VERIFY_TLS, timeout=20)
    next_html = res2.text

    if with_fingerprint:
        mdata_match = re.search(r'name=["\']threeDSMethodData["\'][^>]*value=["\']([^"\']*)["\']', next_html, re.I)
        if mdata_match:
            threeDSMethodData = mdata_match.group(1)
            try:
                session.post("https://test3ds.bcc.kz:3443/way4acs/threeDSMethodURL", data={"threeDSMethodData": threeDSMethodData}, verify=VERIFY_TLS, timeout=10)
            except: pass
            session.post(BASE_URL, data={"threeDSMethodData": threeDSMethodData, "threeDSMethodState": "C"}, verify=VERIFY_TLS, timeout=10)
            res_fp = session.post(BASE_URL, data={"threeDSMethodData": threeDSMethodData, "threeDSMethodState": "N"}, verify=VERIFY_TLS, timeout=10)
            next_html = res_fp.text

    action_match = re.search(r'action=["\']([^"\']+)["\']', next_html, re.I)
    creq_match = re.search(r'name=["\']creq["\'][^>]*value=["\']([^"\']*)["\']', next_html, re.I)

    if action_match and creq_match:
        form_action = action_match.group(1)
        creq = creq_match.group(1)
        sess_m = re.search(r'name=["\']threeDSSessionData["\'][^>]*value=["\']([^"\']*)["\']', next_html, re.I)
        threeDSSessionData = sess_m.group(1) if sess_m else ""

        res_acs = session.post(form_action, data={"creq": creq, "threeDSSessionData": threeDSSessionData}, verify=VERIFY_TLS, timeout=15)
        step7_url = re.search(r'action=["\']([^"\']+)["\']', res_acs.text, re.I).group(1)
        inputs_acs = extract_form_inputs(res_acs.text)
        inputs_acs["PASSWORD"] = "1111"
        inputs_acs["btSubmit"] = "Submit"

        res_pwd = session.post(step7_url, data=inputs_acs, verify=VERIFY_TLS, timeout=15)
        step8_url = re.search(r'action=["\']([^"\']+)["\']', res_pwd.text, re.I).group(1)
        inputs_cres = extract_form_inputs(res_pwd.text)

        res_final = session.post(step8_url, data=inputs_cres, verify=VERIFY_TLS, timeout=15)
        final_inputs = extract_form_inputs(res_final.text)
        final_raw = res_final.text
    else:
        final_inputs = extract_form_inputs(next_html)
        final_raw = next_html

    # Only values actually returned by the gateway count: a missing RC must
    # never be reported as a successful transaction.
    clean_resp_json = {
        "TERMINAL": final_inputs.get("TERMINAL", TERMINAL),
        "ACTION": final_inputs.get("ACTION", ""),
        "RC": final_inputs.get("RC", ""),
        "RC_TEXT": final_inputs.get("RC_TEXT", "Нет ответа шлюза" if "RC" not in final_inputs else ""),
        "APPROVAL": final_inputs.get("APPROVAL", ""),
        "AMOUNT": final_inputs.get("AMOUNT", amount),
        "CURRENCY": final_inputs.get("CURRENCY", CURRENCY),
        "ORDER": final_inputs.get("ORDER", order),
        "RRN": final_inputs.get("RRN", ""),
        "INT_REF": final_inputs.get("INT_REF", ""),
        "MERCH_RN_ID": merch_rn_id,
        "TIMESTAMP": final_inputs.get("TIMESTAMP", timestamp),
        "NONCE": nonce,
        "P_SIGN": final_inputs.get("P_SIGN", ""),
    }

    raw_resp_str = (
        f"HTTP/1.1 200 OK\nContent-Type: application/json; charset=utf-8\n\n"
        f"{json.dumps(clean_resp_json, indent=2, ensure_ascii=False)}"
    )

    return {
        "order": order,
        "amount": amount,
        "merch_rn_id": merch_rn_id,
        "rrn": clean_resp_json["RRN"],
        "int_ref": clean_resp_json["INT_REF"],
        "nonce": nonce,
        "timestamp": timestamp,
        "req_raw": raw_req_step1,
        "resp_raw": raw_resp_str,
        "status": "Success" if clean_resp_json["RC"] == "00" and clean_resp_json["ACTION"] == "0" else "Fail"
    }
