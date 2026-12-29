// Checks the app's pure rules without Xcode or a simulator (run by .github/workflows/ios-build.yml):
//   swiftc "ARX Sales/ARX Sales/TwoStepRule.swift" "ARX Sales/ARX Sales/OfflineQueueRule.swift" "ARX Sales/ARX Sales/SaveCardRule.swift" "ARX Sales/LogicTests/main.swift" -o /tmp/logic && /tmp/logic
// This folder is outside the app target, so none of it ships.
import Foundation

var failures = 0
func check(_ name: String, _ ok: Bool) {
    print(ok ? "ok    \(name)" : "FAIL  \(name)")
    if !ok { failures += 1 }
}

typealias R = TwoStepRule
let flags = [(false, false), (false, true), (true, false), (true, true)]

// The server's answer always wins.
for (passed, hasApp) in flags {
    check("ok -> main (\(passed), \(hasApp))", R.screen(answer: .need("ok"), passed: passed, hasApp: hasApp) == .main)
    check("challenge -> code (\(passed), \(hasApp))", R.screen(answer: .need("challenge"), passed: passed, hasApp: hasApp) == .code)
    check("enroll -> set-up (\(passed), \(hasApp))", R.screen(answer: .need("enroll"), passed: passed, hasApp: hasApp) == .setUp)
    check("signed out -> sign in (\(passed), \(hasApp))", R.screen(answer: .signedOut, passed: passed, hasApp: hasApp) == .signIn)
}
// Without one, only a person with an app who has not entered the code is held.
for answer in [TwoStepAnswer.noAnswer, .refused, .need("something new")] {
    check("\(answer), no app -> main", R.screen(answer: answer, passed: false, hasApp: false) == .main)
    check("\(answer), app, not passed -> code", R.screen(answer: answer, passed: false, hasApp: true) == .code)
    check("\(answer), app, passed -> main", R.screen(answer: answer, passed: true, hasApp: true) == .main)
    check("\(answer), no app, passed -> main", R.screen(answer: answer, passed: true, hasApp: false) == .main)
}

func token(_ json: String) -> String {
    let body = Data(json.utf8).base64EncodedString()
        .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    return "e30.\(body).sig"
}
for pad in ["", "a", "ab", "abc"] {
    check("aal2 token passes, padding \(pad.count)", R.isPassed(accessToken: token("{\"aal\":\"aal2\",\"x\":\"\(pad)\"}")))
}
check("aal1 token does not pass", !R.isPassed(accessToken: token("{\"aal\":\"aal1\"}")))
check("token without the claim does not pass", !R.isPassed(accessToken: token("{}")))
check("junk does not pass", !R.isPassed(accessToken: "junk") && !R.isPassed(accessToken: nil) && !R.isPassed(accessToken: "a.!!.c"))

check("pasted code with a space", R.cleanCode("123 456") == "123456")
check("extra digits dropped", R.cleanCode("1234567") == "123456")
check("letters dropped", R.cleanCode("12ab") == "12")

check("token owner, lower case", R.userId(accessToken: token("{\"sub\":\"AB-1\"}")) == "ab-1")
check("no owner in junk", R.userId(accessToken: "junk") == nil)

// The offline queue. A door is only counted against once the sign-in is known to be fine.
typealias Q = OfflineQueueRule
for status in [401, 500, 503] {
    check("\(status), code needed -> stop", Q.after(status: status, why: .need("challenge"), appOpen: false, attempts: 9) == .stop)
    check("\(status), code needed, screen not switched yet -> stop", Q.after(status: status, why: .need("challenge"), appOpen: true, attempts: 9) == .stop)
    check("\(status), set-up needed -> stop", Q.after(status: status, why: .need("enroll"), appOpen: true, attempts: 9) == .stop)
    check("\(status), signed out -> stop", Q.after(status: status, why: .signedOut, appOpen: false, attempts: 9) == .stop)
    check("\(status), no answer -> wait, not counted", Q.after(status: status, why: .noAnswer, appOpen: true, attempts: 99) == .wait)
    check("\(status), sign-in fine but app closed -> stop", Q.after(status: status, why: .need("ok"), appOpen: false, attempts: 99) == .stop)
    check("\(status) keeps a new door", Q.keepsNewDoor(status: status))
}
check("real 500 -> backs off", Q.after(status: 500, why: .need("ok"), appOpen: true, attempts: 1) == .retry(seconds: 2))
check("real 500, 10th -> needs attention", Q.after(status: 500, why: .need("ok"), appOpen: true, attempts: 10) == .needsAttention)
check("real 401, 2nd -> retry", Q.after(status: 401, why: .refused, appOpen: true, attempts: 2) == .retry(seconds: 2))
check("real 401, 3rd -> needs attention", Q.after(status: 401, why: .refused, appOpen: true, attempts: 3) == .needsAttention)
check("400 is the door's own problem", Q.after(status: 400, why: .need("ok"), appOpen: true, attempts: 1) == .needsAttention && !Q.keepsNewDoor(status: 400))
check("backoff is capped", Q.afterNoSignal(attempts: 9) == .retry(seconds: 120))

// "Save a card for payment": the server's state decides, and a saved card is never taken back by a late answer.
typealias C = SaveCardRule
check("ask -> ask", C.next(state: "ask", now: .checking) == .ask)
check("saved -> saved", C.next(state: "saved", now: .ask) == .saved)
check("on_file -> on file", C.next(state: "on_file", now: .checking) == .onFile)
check("closed -> closed", C.next(state: "closed", now: .ask) == .closed)
for state in ["ask", "closed", "off"] { check("late \(state) keeps saved", C.next(state: state, now: .saved) == .saved) }
for state in ["off", "something new"] { check("\(state) -> not offered", C.next(state: state, now: .checking) == .notOffered) }
check("404 = closed while open, not offered at first", C.refused(status: 404, now: .ask) == .closed && C.refused(status: 403, now: .checking) == .notOffered)
check("503 / 401 / no signal = keep the screen", C.refused(status: 503, now: .ask) == nil && C.refused(status: 401, now: .ask) == nil && C.refused(status: 0, now: .checking) == nil)

if failures > 0 {
    print("\(failures) failed")
    exit(1)
}
print("all passed")
