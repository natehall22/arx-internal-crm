// Checks the app's pure rules without Xcode or a simulator (run by .github/workflows/ios-build.yml):
//   swiftc "ARX Sales/ARX Sales/TwoStepRule.swift" "ARX Sales/LogicTests/main.swift" -o /tmp/logic && /tmp/logic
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

if failures > 0 {
    print("\(failures) failed")
    exit(1)
}
print("all passed")
