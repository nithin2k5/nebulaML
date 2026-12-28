"""An invitation works once, until it is cancelled, replaced or its person is removed."""

import re

import jwt
import pytest
from fastapi import HTTPException

from app.api.v1.endpoints import collaboration as team
from app.core.config import settings

pytestmark = pytest.mark.integration

OWNER = {"id": 1, "email": "x@test", "username": "x"}
GUEST = {"id": 2, "email": "guest@test", "username": "guest"}


@pytest.fixture
def links(isolated_mysql, monkeypatch):
    isolated_mysql.execute("INSERT INTO users(username, email, password_hash) VALUES ('guest','guest@test','-')")
    sent = []
    monkeypatch.setattr(team, "send_project_invite_email",
                        lambda **mail: sent.append(re.search("token=(.+)", mail["invite_link"])[1]) or True)
    monkeypatch.setattr(team.plans, "check_teammates", lambda *args: None)
    return sent


async def invite(role="annotator"):
    await team.add_member("d", team.AddMemberRequest(query="guest", role=role), OWNER)


async def accept(token):
    return await team.accept_invite(team.AcceptInviteRequest(token=token), GUEST)


async def refused(token):
    with pytest.raises(HTTPException) as error:
        await accept(token)
    assert error.value.status_code == 400
    return error.value.detail


async def listing(user=OWNER):
    return await team.get_members("d", user)


async def test_a_removed_member_cannot_return_with_the_old_link(links):
    await invite("admin")
    await accept(links[0])
    assert [m["role"] for m in (await listing())["members"]] == ["owner", "admin"]
    assert (await listing())["invitations"] == []
    await team.remove_member("d", 2, OWNER)
    assert "used" in await refused(links[0])


async def test_removing_someone_also_ends_an_unused_invitation(links):
    await invite()
    await team.remove_member("d", 2, OWNER)
    await refused(links[0])


async def test_a_new_invitation_replaces_the_earlier_one(links):
    await invite("admin")
    await invite("viewer")
    waiting = (await listing())["invitations"]
    assert [(i["email"], i["role"]) for i in waiting] == [("guest@test", "viewer")]
    await refused(links[0])
    await accept(links[1])
    assert (await listing())["members"][1]["role"] == "viewer"


async def test_a_cancelled_invitation_stops_working(links):
    await invite()
    [waiting] = (await listing())["invitations"]
    with pytest.raises(HTTPException) as denied:
        team.cancel_invitation("d", waiting["id"], GUEST)
    assert denied.value.status_code == 403
    team.cancel_invitation("d", waiting["id"], OWNER)
    await refused(links[0])
    with pytest.raises(HTTPException) as gone:
        team.cancel_invitation("d", waiting["id"], OWNER)
    assert gone.value.status_code == 404


async def test_only_admins_see_who_was_invited(links, isolated_mysql):
    await invite()
    isolated_mysql.execute("INSERT INTO project_members(dataset_id,user_id,role) VALUES ('d',2,'viewer')")
    assert (await listing(GUEST))["invitations"] == []
    assert len((await listing())["invitations"]) == 1


async def test_a_link_from_before_invitations_were_stored_is_refused(links):
    await invite()
    claims = jwt.decode(links[0], settings.secret_key, algorithms=[settings.algorithm])
    del claims["jti"]
    await refused(jwt.encode(claims, settings.secret_key, algorithm=settings.algorithm))


async def test_the_role_comes_from_the_stored_invitation(links, isolated_mysql):
    await invite("viewer")
    claims = jwt.decode(links[0], settings.secret_key, algorithms=[settings.algorithm])
    await accept(jwt.encode({**claims, "role": "admin"}, settings.secret_key, algorithm=settings.algorithm))
    isolated_mysql.execute("SELECT role FROM project_members WHERE user_id = 2")
    assert isolated_mysql.fetchone() == ("viewer",)


async def test_nothing_is_stored_when_the_email_cannot_be_sent(links, monkeypatch):
    monkeypatch.setattr(team, "send_project_invite_email", lambda **mail: False)
    with pytest.raises(HTTPException):
        await invite()
    assert (await listing())["invitations"] == []
