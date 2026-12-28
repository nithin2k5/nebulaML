"""Emailed codes confirm only what they were sent for, and asking for one never tells who has an account."""

import pytest
from fastapi import BackgroundTasks, HTTPException
from starlette.requests import Request

from app.api.v1.endpoints import auth

pytestmark = pytest.mark.integration

USER = {"id": 1, "email": "me@example.com"}


@pytest.fixture
def codes(isolated_mysql, monkeypatch):
    isolated_mysql.execute("UPDATE users SET email = 'me@example.com' WHERE id = 1")
    sent = []
    monkeypatch.setattr(auth, "send_otp_email", lambda to, code: sent.append((to, code)))
    monkeypatch.setattr(auth.limiter, "enabled", False)
    return sent


def request():
    return Request({"type": "http", "method": "POST", "path": "/", "headers": [], "client": ("1.1.1.1", 1)})


async def in_background(route, body):
    tasks = BackgroundTasks()
    answer = await route(request(), body, tasks)
    await tasks()
    return answer


async def sign_in_code():
    await in_background(auth.login, auth.UserLogin(email="me@example.com"))


async def sign_in(code):
    return await auth.verify_otp(request(), auth.UserVerify(email="me@example.com", otp=code))


async def ask_to_change():
    await auth.request_change_email_current(request(), USER)


async def confirm_current(code, new="new@example.com"):
    await auth.verify_change_email_current(request(), auth.EmailChangeVerifyCurrent(otp=code, new_email=new), USER)


async def confirm_new(code):
    return await auth.verify_change_email_new(request(), auth.EmailChangeVerifyNew(otp=code), USER)


async def rejected(call):
    with pytest.raises(HTTPException) as error:
        await call
    assert error.value.status_code == 400


def email(cursor):
    cursor.execute("SELECT email FROM users WHERE id = 1")
    return cursor.fetchone()[0]


async def test_the_normal_change_works(codes, isolated_mysql):
    await ask_to_change()
    await confirm_current(codes[-1][1])
    assert codes[-1][0] == "new@example.com"
    assert (await confirm_new(codes[-1][1]))["email"] == "new@example.com"
    assert email(isolated_mysql) == "new@example.com"
    await rejected(confirm_new(codes[-1][1]))


async def test_a_sign_in_code_does_not_confirm_a_new_address(codes, isolated_mysql):
    await ask_to_change()
    await confirm_current(codes[-1][1], "someone-else@example.com")
    await sign_in_code()  # goes to the old address
    assert codes[-1][0] == "me@example.com"
    await rejected(confirm_new(codes[-1][1]))
    assert email(isolated_mysql) == "me@example.com"


async def test_a_sign_in_code_does_not_start_a_change(codes):
    await sign_in_code()
    await rejected(confirm_current(codes[-1][1]))
    assert (await sign_in(codes[-1][1]))["access_token"]


async def test_a_code_sent_to_the_new_address_does_not_sign_in(codes):
    await ask_to_change()
    await rejected(sign_in(codes[-1][1]))
    await confirm_current(codes[-1][1])
    await rejected(sign_in(codes[-1][1]))


@pytest.mark.parametrize("step", ["current", "new"])
async def test_guessing_ends_the_code(codes, isolated_mysql, step):
    await ask_to_change()
    confirm = confirm_current
    if step == "new":
        await confirm_current(codes[-1][1])
        confirm = confirm_new
    for _ in range(auth.MAX_OTP_ATTEMPTS):
        await rejected(confirm("000000"))
    await rejected(confirm(codes[-1][1]))
    assert email(isolated_mysql) == "me@example.com"


async def sign_up(address, username):
    return await auth.register(request(), auth.UserRegister(username=username, email=address, role="user"))


async def test_signing_up_twice_leads_to_the_account_you_have(codes, isolated_mysql):
    new, existing = await sign_up("new@example.com", "newcomer"), await sign_up("me@example.com", "someone")
    assert new["message"] == existing["message"]
    assert [to for to, _ in codes] == ["new@example.com", "me@example.com"]
    signed_in = await sign_in(codes[-1][1])
    assert (signed_in["user"]["id"], signed_in["user"]["username"]) == (1, "x")
    isolated_mysql.execute("SELECT COUNT(*) FROM users")
    assert isolated_mysql.fetchone() == (1,)


async def test_a_new_code_is_answered_the_same_for_everyone(codes):
    await sign_up("waiting@example.com", "waiting")
    codes.clear()
    answers = [await in_background(auth.resend_otp, auth.EmailRequest(email=address))
               for address in ("me@example.com", "waiting@example.com", "nobody@example.com")]
    assert answers[0] == answers[1] == answers[2]
    assert [to for to, _ in codes] == ["me@example.com", "waiting@example.com"]


async def test_looking_up_a_username_shows_only_the_name(codes):
    assert await auth.get_user_by_username("x", {"id": 9}) == {"id": 1, "username": "x"}
