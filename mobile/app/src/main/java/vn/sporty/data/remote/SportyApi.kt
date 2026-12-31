package vn.sporty.data.remote

import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Url

interface SportyApi {
    @GET
    suspend fun get(
        @Url url: String,
        @Header("Authorization") auth: String? = null,
    ): Response<ResponseBody>

    @POST
    suspend fun post(
        @Url url: String,
        @Header("Authorization") auth: String? = null,
        @Body body: RequestBody,
    ): Response<ResponseBody>

    @PUT
    suspend fun put(
        @Url url: String,
        @Header("Authorization") auth: String? = null,
        @Body body: RequestBody,
    ): Response<ResponseBody>
}
