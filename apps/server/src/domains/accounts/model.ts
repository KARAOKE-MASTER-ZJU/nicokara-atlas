export interface AccountIdentity {
  id: string;
  username: string;
}

export interface UserAccount extends AccountIdentity {
  must_change_password: boolean;
}

export interface Actor extends AccountIdentity {
  kind?: string;
}

export interface UserSessionResponse {
  username: string;
  access_token: string;
  must_change_password: boolean;
}
