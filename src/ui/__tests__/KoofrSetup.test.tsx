import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KOOFR_ROOT, KOOFR_WEB_APP, type KoofrTransport } from "../../app/koofr";
import type { HttpResponse } from "../../platform/types";
import { KoofrSetup } from "../KoofrSetup";

afterEach(cleanup);
it("never writes before explicit consent and never enables before the user connects", async () => {
  const files = new Map<string,{body:string; tag:string}>();
  let n = 0;
  const http = vi.fn<KoofrTransport>(async ({method,url,headers,body}): Promise<HttpResponse> => {
    if (method === "HEAD") return {status:url.endsWith("/") ? 200 : 404,body:"",headers:{}};
    const existing = files.get(url);
    if (method === "GET") return existing ? {status:200,body:existing.body,headers:{etag:existing.tag}} : {status:404,body:"",headers:{}};
    if (method === "PUT") {
      if (headers["If-None-Match"] === "*" && existing || headers["If-Match"] && headers["If-Match"] !== existing?.tag)
        return {status:412,body:"",headers:{}};
      const tag = '"' + ++n + '"';
      files.set(url,{tag,body:body!});
      return {status:201,body:"",headers:{etag:tag}};
    }
    expect(method).toBe("DELETE");
    expect(headers["If-Match"]).toBe(existing?.tag);
    files.delete(url);
    return {status:204,body:"",headers:{}};
  });
  const onClose = vi.fn();
  const onEnable = vi.fn(async () => {});
  const openExternal = vi.fn();
  render(<KoofrSetup open locale="en" http={http} onClose={onClose} onEnable={onEnable} openExternal={openExternal} />);
  fireEvent.click(screen.getByRole("button",{name:"Open Koofr"}));
  expect(openExternal).toHaveBeenCalledWith(KOOFR_WEB_APP);
  fireEvent.change(screen.getByLabelText("Koofr sign-in email"),{target:{value:"demo@example.invalid"}});
  const field = screen.getByLabelText("App password");
  expect(field).toHaveAttribute("type","password");
  fireEvent.change(field,{target:{value:"demo pass"}});
  fireEvent.click(screen.getByRole("button",{name:"Check connection"}));
  await screen.findByText("Connected. The folder is available.");
  expect(http.mock.calls.map(([r]) => r.method)).toEqual(["HEAD","HEAD"]);
  expect(onEnable).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"Check safe writes"}));
  await screen.findByText("Safe writes verified.");
  expect(files.size).toBe(0);
  expect(onEnable).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:/^Connect$/}));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(onEnable).toHaveBeenCalledWith(expect.objectContaining({
    url:KOOFR_ROOT,provider:"koofr",koofrProof:expect.stringMatching(/^[a-f0-9]{64}$/),
  }));
});

it("invalidates the reviewed state when a field changes", async () => {
  const http = vi.fn<KoofrTransport>(async ({url}) => ({status:url.endsWith("/") ? 200 : 404, body:"", headers:{}}));
  render(<KoofrSetup open http={http} onClose={() => {}} onEnable={async () => {}} openExternal={() => {}} />);
  fireEvent.change(screen.getByLabelText("Почта входа в Koofr"),{target:{value:"demo@example.invalid"}});
  fireEvent.change(screen.getByLabelText("Пароль приложения"),{target:{value:"demo pass"}});
  fireEvent.click(screen.getByRole("button",{name:"Проверить подключение"}));
  await screen.findByRole("button",{name:"Проверить безопасную запись"});
  fireEvent.change(screen.getByLabelText("Папка в Koofr"),{target:{value:"Новая папка"}});
  expect(screen.queryByRole("button",{name:"Проверить безопасную запись"})).toBeNull();
});
